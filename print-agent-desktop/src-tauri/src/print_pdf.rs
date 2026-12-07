//! Printing logic shared by every platform: paper sizes, orientation, paper choice and
//! retry rules. The platform modules do the actual printing.

#[cfg(windows)]
pub use crate::print_windows::{print_label_pdf, print_test_pdf};
#[cfg(target_os = "macos")]
pub use crate::print_macos::{print_label_pdf, print_test_pdf};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintResult {
    pub printer_name: String,
    pub pdf_path: String,
    pub spooler_job_id: i32,
}

pub fn is_print_error_retryable(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    if lower.contains("not installed") {
        return false;
    }
    ["offline", "unavailable", "could not open"]
        .iter()
        .any(|part| lower.contains(part))
}

pub fn paper_inches(paper_size: &str) -> Result<(f32, f32), String> {
    match paper_size.trim().to_ascii_uppercase().replace('×', "X").as_str() {
        "4X6" => Ok((4.0, 6.0)),
        "A6" => Ok((4.13, 5.83)),
        "A5" => Ok((5.83, 8.27)),
        "A4" => Ok((8.27, 11.69)),
        "A3" => Ok((11.69, 16.54)),
        other => Err(format!(
            "Unknown paper size '{other}'. Use A3, A4, A5, A6, or 4x6."
        )),
    }
}

pub fn apply_orientation(width_in: f32, height_in: f32, orientation: Option<&str>) -> (f32, f32) {
    let landscape = orientation
        .unwrap_or("portrait")
        .eq_ignore_ascii_case("landscape");
    if landscape {
        (width_in.max(height_in), width_in.min(height_in))
    } else {
        (width_in.min(height_in), width_in.max(height_in))
    }
}

pub fn fit_dest_rect(src_w: i32, src_h: i32, area_w: i32, area_h: i32) -> (i32, i32, i32, i32) {
    if src_w <= 0 || src_h <= 0 || area_w <= 0 || area_h <= 0 {
        return (0, 0, area_w.max(1), area_h.max(1));
    }
    let scale = (area_w as f32 / src_w as f32).min(area_h as f32 / src_h as f32);
    let width = (src_w as f32 * scale).round().max(1.0) as i32;
    let height = (src_h as f32 * scale).round().max(1.0) as i32;
    let x = (area_w - width) / 2;
    let y = (area_h - height) / 2;
    (x, y, width, height)
}

pub fn portrait_tenths_mm(width_in: f32, height_in: f32) -> (i32, i32) {
    let short = width_in.min(height_in);
    let long = width_in.max(height_in);
    ((short * 254.0).round() as i32, (long * 254.0).round() as i32)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PaperChoice {
    /// DEVMODE `dmPaperSize` value.
    pub code: i16,
    /// Portrait width and length in tenths of a millimetre.
    pub width: i32,
    pub length: i32,
    /// True when the size is one of the driver's own paper forms (not a custom size).
    pub driver_form: bool,
    /// True when the paper is within 3 mm of the request.
    pub exact: bool,
}

/// Picks the paper to ask the driver for.
///
/// `forms` is the driver's own paper list as (code, width, length) in tenths of a millimetre.
/// Many drivers (thermal label printers, "Microsoft Print to PDF") ignore custom sizes and
/// silently fall back to Letter, so a named driver form is preferred:
/// 1. a form within 3 mm of the request,
/// 2. otherwise the closest form within 8% on both sides (e.g. 4x6 on a driver that only has A6),
/// 3. otherwise a standard DEVMODE code, or a custom size as the last resort.
pub fn choose_paper(requested: (i32, i32), forms: &[(u16, i32, i32)]) -> PaperChoice {
    let (want_w, want_h) = requested;
    let mut best: Option<(i32, PaperChoice)> = None;
    for &(code, a, b) in forms {
        if code == 0 || a <= 0 || b <= 0 || code > i16::MAX as u16 {
            continue;
        }
        let (w, h) = (a.min(b), a.max(b));
        let dw = (w - want_w).abs();
        let dh = (h - want_h).abs();
        let exact = dw <= 30 && dh <= 30;
        let near = dw * 100 <= want_w * 8 && dh * 100 <= want_h * 8;
        if !exact && !near {
            continue;
        }
        // Exact matches always win over near ones; then the smallest difference wins.
        let score = if exact { dw + dh } else { 1_000_000 + dw + dh };
        if best.map_or(true, |(current, _)| score < current) {
            best = Some((
                score,
                PaperChoice { code: code as i16, width: w, length: h, driver_form: true, exact },
            ));
        }
    }
    if let Some((_, choice)) = best {
        return choice;
    }
    let near = |w: i32, h: i32| (want_w - w).abs() <= 20 && (want_h - h).abs() <= 20;
    let code = if near(2100, 2970) {
        9 // DMPAPER_A4
    } else if near(1480, 2100) {
        11 // DMPAPER_A5
    } else if near(1050, 1480) {
        70 // DMPAPER_A6
    } else if near(2970, 4200) {
        8 // DMPAPER_A3
    } else {
        256 // DMPAPER_USER
    };
    PaperChoice { code, width: want_w, length: want_h, driver_form: false, exact: code != 256 }
}

/// The papers to try, in order, when opening the driver: the chosen paper, the same paper once
/// more (a busy spooler or reconnecting network queue can fail once), and only for a custom size
/// the closest driver form as a last resort.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn paper_attempts(paper: PaperChoice, requested: (i32, i32), forms: &[(u16, i32, i32)]) -> Vec<PaperChoice> {
    let mut attempts = vec![paper, paper];
    if !paper.driver_form {
        attempts.extend(fallback_paper(requested, forms));
    }
    attempts
}

/// Second try when a driver refuses a custom paper size: the smallest driver form the label fits
/// on (the page is scaled to fit), or the largest form when none is big enough.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn fallback_paper(requested: (i32, i32), forms: &[(u16, i32, i32)]) -> Option<PaperChoice> {
    let (want_w, want_h) = requested;
    let usable = forms
        .iter()
        .filter(|&&(code, a, b)| code != 0 && code <= i16::MAX as u16 && a > 0 && b > 0)
        .map(|&(code, a, b)| (code, a.min(b), a.max(b)));
    let fits = usable
        .clone()
        .filter(|&(_, w, h)| w >= want_w && h >= want_h)
        .min_by_key(|&(_, w, h)| w as i64 * h as i64);
    let (code, width, length) = fits.or_else(|| usable.max_by_key(|&(_, w, h)| w as i64 * h as i64))?;
    Some(PaperChoice { code: code as i16, width, length, driver_form: true, exact: false })
}


#[cfg(test)]
mod tests {
    use super::{
        apply_orientation, choose_paper, fallback_paper, fit_dest_rect, is_print_error_retryable, paper_inches,
        portrait_tenths_mm,
    };

    // "Microsoft Print to PDF"-like list: Letter, A4, A5, A6 (tenths of a mm).
    const PDF_FORMS: [(u16, i32, i32); 4] = [(1, 2159, 2794), (9, 2100, 2970), (11, 1480, 2100), (70, 1050, 1480)];

    #[test]
    fn custom_size_refused_falls_back_to_smallest_form_that_fits() {
        // A driver with only Letter and A4 that refuses custom sizes: 4x6 goes on Letter.
        let forms = [(9, 2100, 2970), (1, 2159, 2794)];
        let choice = fallback_paper((1016, 1524), &forms).unwrap();
        assert_eq!((choice.code, choice.width, choice.length), (1, 2159, 2794));
        assert!(choice.driver_form && !choice.exact);
    }

    #[test]
    fn custom_size_is_retried_once_before_falling_back() {
        // A brief driver failure must not turn a 4x6 label into a scaled print on Letter.
        let forms = [(9, 2100, 2970), (1, 2159, 2794)];
        let custom = choose_paper((1016, 1524), &forms);
        let attempts = super::paper_attempts(custom, (1016, 1524), &forms);
        let codes: Vec<i16> = attempts.iter().map(|choice| choice.code).collect();
        assert_eq!(codes, vec![256, 256, 1]);
        // A driver form is only tried as itself (and once more for a transient failure).
        let a4 = choose_paper((2100, 2970), &forms);
        assert_eq!(super::paper_attempts(a4, (2100, 2970), &forms), vec![a4, a4]);
    }

    #[test]
    fn custom_size_refused_uses_largest_form_when_none_fits() {
        // Only small label forms: an A4 request goes on the largest one and is scaled down.
        let forms = [(120, 500, 300), (121, 1016, 1524), (0, 9999, 9999)];
        let choice = fallback_paper((2100, 2970), &forms).unwrap();
        assert_eq!((choice.code, choice.width, choice.length), (121, 1016, 1524));
        assert!(fallback_paper((1016, 1524), &[]).is_none());
    }

    #[test]
    fn landscape_a6_is_still_looked_up_as_a6() {
        let (w, h) = apply_orientation(4.13, 5.83, Some("landscape"));
        let choice = choose_paper(portrait_tenths_mm(w, h), &PDF_FORMS);
        assert_eq!(choice.code, 70);
        assert!(choice.exact && choice.driver_form);
    }

    #[test]
    fn four_by_six_uses_the_driver_4x6_form_when_present() {
        let mut forms = PDF_FORMS.to_vec();
        forms.push((300, 1016, 1524)); // driver "4 x 6 in" form
        forms.push((301, 1000, 1500)); // driver "100 x 150 mm" form
        let choice = choose_paper(portrait_tenths_mm(4.0, 6.0), &forms);
        assert_eq!(choice.code, 300);
        assert!(choice.exact);
    }

    #[test]
    fn four_by_six_accepts_100x150mm_as_exact() {
        let forms = [(1u16, 2159, 2794), (301u16, 1000, 1500)];
        let choice = choose_paper(portrait_tenths_mm(4.0, 6.0), &forms);
        assert_eq!(choice.code, 301);
        assert!(choice.exact);
    }

    #[test]
    fn four_by_six_falls_back_to_closest_form_instead_of_letter() {
        let choice = choose_paper(portrait_tenths_mm(4.0, 6.0), &PDF_FORMS);
        assert_eq!(choice.code, 70, "A6 is within 8% of 4x6; Letter is not");
        assert!(choice.driver_form && !choice.exact);
    }

    #[test]
    fn landscape_forms_from_the_driver_are_normalised() {
        let forms = [(9u16, 2970, 2100)];
        assert_eq!(choose_paper(portrait_tenths_mm(8.27, 11.69), &forms).code, 9);
    }

    #[test]
    fn no_driver_list_keeps_standard_codes_and_custom_last() {
        assert_eq!(choose_paper(portrait_tenths_mm(4.13, 5.83), &[]).code, 70);
        assert_eq!(choose_paper(portrait_tenths_mm(8.27, 11.69), &[]).code, 9);
        let custom = choose_paper(portrait_tenths_mm(4.0, 6.0), &[]);
        assert_eq!((custom.code, custom.width, custom.length), (256, 1016, 1524));
    }

    #[test]
    fn far_away_forms_are_ignored() {
        let forms = [(1u16, 2159, 2794)];
        assert_eq!(choose_paper(portrait_tenths_mm(4.0, 6.0), &forms).code, 256);
    }

    #[test]
    fn named_paper_sizes_include_a6_and_reject_unknown() {
        assert_eq!(paper_inches("A6").unwrap(), (4.13, 5.83));
        assert_eq!(paper_inches("4x6").unwrap(), (4.0, 6.0));
        assert_eq!(paper_inches("A4").unwrap(), (8.27, 11.69));
        assert!(paper_inches("letter").unwrap_err().contains("Unknown paper size"));
    }

    #[test]
    fn landscape_swaps_to_wider_than_tall() {
        let (w, h) = apply_orientation(4.13, 5.83, Some("landscape"));
        assert!(w > h);
        let (pw, ph) = apply_orientation(8.27, 11.69, Some("portrait"));
        assert!(ph > pw);
    }

    #[test]
    fn fit_dest_rect_preserves_aspect_ratio() {
        let (x, y, w, h) = fit_dest_rect(400, 600, 800, 800);
        assert_eq!((w, h), (533, 800));
        assert_eq!(x, (800 - 533) / 2);
        assert_eq!(y, 0);
        let portrait = fit_dest_rect(600, 400, 800, 800);
        assert_eq!((portrait.2, portrait.3), (800, 533));
    }

    #[test]
    fn missing_printer_is_not_retryable() {
        assert!(!is_print_error_retryable("That printer is not installed in Windows."));
        assert!(is_print_error_retryable("The selected printer is offline or unavailable."));
        assert!(is_print_error_retryable("Windows could not open the selected printer (Windows error 5)."));
    }

}
