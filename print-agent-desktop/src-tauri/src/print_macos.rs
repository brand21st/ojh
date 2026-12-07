//! macOS printing through CUPS (`lpstat`, `lpoptions`, `lp`). CUPS prints the PDF itself;
//! like on Windows, the label goes on one of the printer driver's own page sizes.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use std::path::Path;

use crate::print_pdf::{choose_paper, portrait_tenths_mm, PaperChoice};
#[cfg(target_os = "macos")]
use crate::print_pdf::{apply_orientation, paper_inches, PrintResult};
#[cfg(target_os = "macos")]
use crate::printers::{list_installed_printers, resolve_printer};

/// Runs a CUPS command with the C locale so its output can be parsed.
#[cfg(target_os = "macos")]
pub fn cups_output(program: &str, args: &[&str]) -> Result<String, String> {
    let output = std::process::Command::new(program)
        .args(args)
        .env("LC_ALL", "C")
        .env("LANG", "C")
        .output()
        .map_err(|error| format!("{program} could not run: {error}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    if output.status.success() || !stdout.trim().is_empty() {
        return Ok(stdout);
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    // An empty CUPS setup makes lpstat fail with "No destinations added."
    if stderr.contains("No destinations") {
        return Ok(String::new());
    }
    Err(stderr.trim().to_string())
}

/// Named sizes CUPS drivers commonly use, portrait, in tenths of a millimetre.
fn named_size(name: &str) -> Option<(i32, i32)> {
    let base = name.split('.').next().unwrap_or(name).to_ascii_lowercase();
    Some(match base.as_str() {
        "a3" => (2970, 4200),
        "a4" => (2100, 2970),
        "a5" => (1480, 2100),
        "a6" => (1050, 1480),
        "letter" => (2159, 2794),
        "legal" => (2159, 3556),
        "4x6" | "4x6in" => (1016, 1524),
        _ => return None,
    })
}

fn portrait(a: f32, b: f32) -> (i32, i32) {
    let (w, h) = (a.round() as i32, b.round() as i32);
    (w.min(h), w.max(h))
}

/// `w288h432`: width and height in points.
fn points_size(name: &str) -> Option<(i32, i32)> {
    let rest = name.strip_prefix('w')?;
    let (w, h) = rest.split_once('h')?;
    let w: f32 = w.parse().ok()?;
    let h: f32 = h.parse().ok()?;
    (w > 0.0 && h > 0.0).then(|| portrait(w / 72.0 * 254.0, h / 72.0 * 254.0))
}

/// PWG self-describing names such as `na_index-4x6_4x6in` or `iso_a6_105x148mm`.
fn pwg_size(name: &str) -> Option<(i32, i32)> {
    let dims = name.rsplit('_').next()?;
    let (dims, scale) = if let Some(d) = dims.strip_suffix("in") {
        (d, 254.0)
    } else if let Some(d) = dims.strip_suffix("mm") {
        (d, 10.0)
    } else {
        return None;
    };
    let (w, h) = dims.split_once('x')?;
    let w: f32 = w.parse().ok()?;
    let h: f32 = h.parse().ok()?;
    (w > 0.0 && h > 0.0).then(|| portrait(w * scale, h * scale))
}

/// Reads the driver's page sizes from `lpoptions -p <queue> -l` output as
/// (PageSize name, portrait width, portrait length) in tenths of a millimetre.
pub fn parse_page_sizes(lpoptions_l: &str) -> Vec<(String, i32, i32)> {
    let Some(line) = lpoptions_l.lines().find(|line| {
        let key = line.split(['/', ':']).next().unwrap_or("").trim();
        key == "PageSize" || key == "media"
    }) else {
        return Vec::new();
    };
    let Some((_, values)) = line.split_once(':') else {
        return Vec::new();
    };
    values
        .split_whitespace()
        .map(|value| value.trim_start_matches('*'))
        .filter(|value| !value.starts_with("Custom."))
        .filter_map(|value| {
            let (w, h) = named_size(value).or_else(|| points_size(value)).or_else(|| pwg_size(value))?;
            Some((value.to_string(), w, h))
        })
        .collect()
}

/// Picks the `media=` value for a label of `width_in` x `height_in` inches: the driver's own
/// page size when one is exact or close, otherwise a custom size.
pub fn choose_media(width_in: f32, height_in: f32, sizes: &[(String, i32, i32)]) -> (String, PaperChoice) {
    let requested = portrait_tenths_mm(width_in, height_in);
    let forms: Vec<(u16, i32, i32)> = sizes
        .iter()
        .take(i16::MAX as usize)
        .enumerate()
        .map(|(index, size)| ((index + 1) as u16, size.1, size.2))
        .collect();
    let choice = choose_paper(requested, &forms);
    if choice.driver_form {
        if let Some(size) = sizes.get(choice.code as usize - 1) {
            return (size.0.clone(), choice);
        }
    }
    let short = width_in.min(height_in);
    let long = width_in.max(height_in);
    (format!("Custom.{short}x{long}in"), PaperChoice { driver_form: false, ..choice })
}

pub fn lp_args(queue: &str, media: &str, copies: u32, landscape: bool, file: &Path) -> Vec<String> {
    let mut args = vec![
        "-d".to_string(),
        queue.to_string(),
        "-n".to_string(),
        copies.max(1).to_string(),
        "-o".to_string(),
        format!("media={media}"),
        "-o".to_string(),
        "fit-to-page".to_string(),
    ];
    if landscape {
        args.push("-o".to_string());
        args.push("orientation-requested=4".to_string());
    }
    args.push(file.display().to_string());
    args
}

/// `request id is TVS_LP46-42 (1 file(s))` -> 42.
pub fn parse_request_id(stdout: &str) -> Option<i32> {
    let rest = stdout.split("request id is ").nth(1)?;
    let id = rest.split_whitespace().next()?;
    id.rsplit('-').next()?.parse().ok()
}

#[cfg(target_os = "macos")]
fn submit_to_cups(
    pdf_path: &Path,
    queue: &str,
    width_in: f32,
    height_in: f32,
    copies: u32,
    landscape: bool,
) -> Result<i32, String> {
    let options = cups_output("lpoptions", &["-p", queue, "-l"]).unwrap_or_default();
    let sizes = parse_page_sizes(&options);
    let (media, choice) = choose_media(width_in, height_in, &sizes);
    let requested = portrait_tenths_mm(width_in, height_in);
    crate::diagnostics::event(
        "paper_choice",
        serde_json::json!({
            "printer": queue,
            "requestedTenthsMm": [requested.0, requested.1],
            "media": media,
            "chosenTenthsMm": [choice.width, choice.length],
            "driverForm": choice.driver_form,
            "exact": choice.exact,
        }),
    );
    let args = lp_args(queue, &media, copies, landscape, pdf_path);
    let output = std::process::Command::new("lp")
        .args(&args)
        .env("LC_ALL", "C")
        .env("LANG", "C")
        .output()
        .map_err(|error| format!("The Mac print system could not open lp: {error}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    match parse_request_id(&stdout) {
        Some(id) if output.status.success() => Ok(id),
        _ => {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let detail = if stderr.trim().is_empty() { stdout.trim().to_string() } else { stderr.trim().to_string() };
            Err(format!("The Mac print system did not accept the label: {detail}"))
        }
    }
}

#[cfg(target_os = "macos")]
pub fn print_test_pdf(
    directory: &Path,
    printer_name: &str,
    preferred_local_id: Option<&str>,
) -> Result<PrintResult, String> {
    let printers = list_installed_printers()?;
    let printer = resolve_printer(&printers, printer_name, preferred_local_id)?;
    std::fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let pdf_path = directory.join("postbus-test-label.pdf");
    std::fs::write(&pdf_path, crate::test_pdf::build_test_pdf()).map_err(|error| error.to_string())?;
    let spooler_job_id = submit_to_cups(&pdf_path, &printer.name, 4.0, 6.0, 1, false)?;
    Ok(PrintResult {
        printer_name: printer.name.clone(),
        pdf_path: pdf_path.display().to_string(),
        spooler_job_id,
    })
}

#[cfg(target_os = "macos")]
pub fn print_label_pdf(
    pdf_path: &Path,
    printer_name: &str,
    paper_size: &str,
    copies: u32,
    orientation: Option<&str>,
    preferred_local_id: Option<&str>,
) -> Result<i32, String> {
    let printers = list_installed_printers()?;
    let printer = resolve_printer(&printers, printer_name, preferred_local_id)?;
    let paper = paper_inches(paper_size)?;
    let landscape = orientation.unwrap_or("portrait").eq_ignore_ascii_case("landscape");
    let (width_in, height_in) = apply_orientation(paper.0, paper.1, orientation);
    submit_to_cups(pdf_path, &printer.name, width_in, height_in, copies, landscape)
}

#[cfg(test)]
mod tests {
    use super::{choose_media, lp_args, parse_page_sizes, parse_request_id};
    use std::path::Path;

    const LPOPTIONS: &str = "PageSize/Media Size: *Letter A4 A6 w288h432 na_index-4x6_4x6in Custom.WIDTHxHEIGHT\nResolution/Resolution: *203dpi\n";

    #[test]
    fn page_sizes_parse_ppd_pwg_and_wxh() {
        let sizes = parse_page_sizes(LPOPTIONS);
        let find = |name: &str| sizes.iter().find(|s| s.0 == name).map(|s| (s.1, s.2));
        assert_eq!(find("Letter"), Some((2159, 2794)));
        assert_eq!(find("A4"), Some((2100, 2970)));
        assert_eq!(find("A6"), Some((1050, 1480)));
        assert_eq!(find("w288h432"), Some((1016, 1524)));
        assert_eq!(find("na_index-4x6_4x6in"), Some((1016, 1524)));
        assert!(sizes.iter().all(|s| !s.0.starts_with("Custom")));
        assert_eq!(sizes.len(), 5);
    }

    #[test]
    fn pwg_mm_sizes_and_landscape_pairs_are_portrait() {
        let sizes = parse_page_sizes("PageSize/Media Size: iso_a6_105x148mm w432h288\n");
        assert_eq!(sizes[0], ("iso_a6_105x148mm".to_string(), 1050, 1480));
        assert_eq!(sizes[1], ("w432h288".to_string(), 1016, 1524));
    }

    #[test]
    fn mac_media_prefers_exact_driver_size() {
        let (media, choice) = choose_media(4.0, 6.0, &parse_page_sizes(LPOPTIONS));
        assert_eq!(media, "w288h432");
        assert!(choice.exact && choice.driver_form);
    }

    #[test]
    fn mac_media_falls_back_to_closest_page_size() {
        let sizes = parse_page_sizes("PageSize/Media Size: *Letter A4 A6\n");
        let (media, choice) = choose_media(4.0, 6.0, &sizes);
        assert_eq!(media, "A6");
        assert!(choice.driver_form && !choice.exact);
        let (custom, choice) = choose_media(4.0, 6.0, &parse_page_sizes("Resolution/Resolution: *203dpi\n"));
        assert_eq!(custom, "Custom.4x6in");
        assert!(!choice.driver_form);
        let (landscape, _) = choose_media(6.0, 4.0, &[]);
        assert_eq!(landscape, "Custom.4x6in");
    }

    #[test]
    fn lp_args_are_exact() {
        let file = Path::new("/tmp/a.pdf");
        assert_eq!(
            lp_args("TVS_LP46", "w288h432", 2, false, file),
            ["-d", "TVS_LP46", "-n", "2", "-o", "media=w288h432", "-o", "fit-to-page", "/tmp/a.pdf"]
        );
        assert_eq!(
            lp_args("TVS_LP46", "A6", 0, true, file),
            ["-d", "TVS_LP46", "-n", "1", "-o", "media=A6", "-o", "fit-to-page", "-o", "orientation-requested=4", "/tmp/a.pdf"]
        );
    }

    #[test]
    fn request_id_parses() {
        assert_eq!(parse_request_id("request id is TVS_LP46-42 (1 file(s))"), Some(42));
        assert_eq!(parse_request_id("request id is My-Queue-7 (1 file(s))\n"), Some(7));
        assert_eq!(parse_request_id("lp: Error - no default destination available."), None);
    }

    /// Prints the test label to a real CUPS queue (CI creates one that writes to a file).
    /// POSTBUS_TEST_QUEUE (default PostBusTest), POSTBUS_TEST_OUTPUT_DIR (where the queue writes).
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore]
    fn real_print_to_cups_queue() {
        let queue = std::env::var("POSTBUS_TEST_QUEUE").unwrap_or_else(|_| "PostBusTest".into());
        let output_dir = std::path::PathBuf::from(
            std::env::var("POSTBUS_TEST_OUTPUT_DIR").expect("POSTBUS_TEST_OUTPUT_DIR is set"),
        );
        let work = std::env::temp_dir().join("postbus-real-print-mac");
        let result = super::print_test_pdf(&work, &queue, None).expect("print the test label");
        let job = format!("{queue}-{}", result.spooler_job_id);
        let started = std::time::Instant::now();
        loop {
            let done = super::cups_output("lpstat", &["-W", "completed", "-o", &queue]).unwrap_or_default();
            if done.lines().any(|line| line.split_whitespace().next() == Some(job.as_str())) {
                break;
            }
            assert!(started.elapsed().as_secs() < 90, "job {job} did not complete: {done}");
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
        let written: Vec<_> = std::fs::read_dir(&output_dir)
            .expect("output dir")
            .filter_map(Result::ok)
            .filter(|entry| entry.metadata().map(|m| m.is_file() && m.len() > 0).unwrap_or(false))
            .collect();
        assert!(!written.is_empty(), "no printed output in {}", output_dir.display());
    }
}
