//! Windows printing: render each PDF page with Windows.Data.Pdf and draw it through the
//! installed printer driver (GDI), using the driver's own paper forms.

use std::fs;
use std::io::Cursor;
use std::path::PathBuf;

use crate::print_pdf::{
    apply_orientation, choose_paper, fit_dest_rect, paper_attempts, paper_inches, portrait_tenths_mm, PaperChoice, PrintResult,
};
use crate::printers::{list_installed_printers, resolve_printer};

pub fn print_test_pdf(
    directory: &std::path::Path,
    printer_name: &str,
    preferred_local_id: Option<&str>,
) -> Result<PrintResult, String> {
    let printers = list_installed_printers()?;
    let printer = resolve_printer(&printers, printer_name, preferred_local_id)?;
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let pdf_path = directory.join("postbus-test-label.pdf");
    fs::write(&pdf_path, crate::test_pdf::build_test_pdf()).map_err(|error| error.to_string())?;
    let bitmap = render_pdf_page(&pdf_path, 0)?;
    let spooler_job_id = submit_bitmap_to_driver(&bitmap, &printer.name, 4.0, 6.0, 1, Some("portrait"))?;
    Ok(PrintResult {
        printer_name: printer.name.clone(),
        pdf_path: pdf_path.display().to_string(),
        spooler_job_id,
    })
}

struct PageBitmap {
    width: i32,
    height: i32,
    /// Top-down BGRA pixels.
    pixels: Vec<u8>,
}

pub fn print_label_pdf(
    pdf_path: &std::path::Path,
    printer_name: &str,
    paper_size: &str,
    copies: u32,
    orientation: Option<&str>,
    preferred_local_id: Option<&str>,
) -> Result<i32, String> {
    let printers = list_installed_printers()?;
    let printer = resolve_printer(&printers, printer_name, preferred_local_id)?;
    let path = pdf_path.to_path_buf();
    let pages = pdf_page_count(&path)?;
    if pages == 0 {
        return Err("The label PDF has no pages.".into());
    }
    let paper = paper_inches(paper_size)?;
    let (width_in, height_in) = apply_orientation(paper.0, paper.1, orientation);
    let copies = copies.max(1);
    let mut last_job = 0;
    for index in 0..pages {
        let bitmap = render_pdf_page(&path, index)?;
        last_job = submit_bitmap_to_driver(&bitmap, &printer.name, width_in, height_in, copies, orientation)?;
    }
    Ok(last_job)
}

/// Test hook: runs the exact production path (resolve printer, render every PDF page,
/// submit through the driver) but writes the spooled output to `output_file`.
#[cfg(test)]
pub fn print_label_pdf_to_file(
    pdf_path: &std::path::Path,
    printer_name: &str,
    paper_size: &str,
    copies: u32,
    orientation: Option<&str>,
    output_file: &std::path::Path,
) -> Result<i32, String> {
    let printers = list_installed_printers()?;
    let printer = resolve_printer(&printers, printer_name, None)?;
    let path = pdf_path.to_path_buf();
    let pages = pdf_page_count(&path)?;
    if pages == 0 {
        return Err("The label PDF has no pages.".into());
    }
    let paper = paper_inches(paper_size)?;
    let (width_in, height_in) = apply_orientation(paper.0, paper.1, orientation);
    let mut last_job = 0;
    for index in 0..pages {
        let bitmap = render_pdf_page(&path, index)?;
        last_job = submit_bitmap_to_driver_with_output(
            &bitmap,
            &printer.name,
            width_in,
            height_in,
            copies.max(1),
            orientation,
            Some(output_file),
        )?;
    }
    Ok(last_job)
}

fn pdf_page_count(pdf_path: &PathBuf) -> Result<u32, String> {
    use windows::core::HSTRING;
    use windows::Data::Pdf::PdfDocument;
    use windows::Storage::StorageFile;
    let path = HSTRING::from(pdf_path.as_os_str().to_string_lossy().as_ref());
    let file = StorageFile::GetFileFromPathAsync(&path)
        .map_err(|error| error.to_string())?
        .join()
        .map_err(|error| error.to_string())?;
    let document = PdfDocument::LoadFromFileAsync(&file)
        .map_err(|error| error.to_string())?
        .join()
        .map_err(|error| error.to_string())?;
    Ok(document.PageCount().map_err(|error| error.to_string())?)
}

fn render_pdf_page(pdf_path: &PathBuf, page_index: u32) -> Result<PageBitmap, String> {
    use windows::core::HSTRING;
    use windows::Data::Pdf::{PdfDocument, PdfPageRenderOptions};
    use windows::Storage::StorageFile;
    use windows::Storage::Streams::{DataReader, InMemoryRandomAccessStream};

    let path = HSTRING::from(pdf_path.as_os_str().to_string_lossy().as_ref());
    let file = StorageFile::GetFileFromPathAsync(&path)
        .map_err(|error| error.to_string())?
        .join()
        .map_err(|error| error.to_string())?;
    let document = PdfDocument::LoadFromFileAsync(&file)
        .map_err(|error| error.to_string())?
        .join()
        .map_err(|error| error.to_string())?;
    if page_index >= document.PageCount().map_err(|error| error.to_string())? {
        return Err("The label PDF has no pages.".into());
    }
    let page = document.GetPage(page_index).map_err(|error| error.to_string())?;
    let size = page.Size().map_err(|error| error.to_string())?;
    let dest_w = ((size.Width / 96.0) * 300.0).round().max(1.0) as u32;
    let dest_h = ((size.Height / 96.0) * 300.0).round().max(1.0) as u32;
    let options = PdfPageRenderOptions::new().map_err(|error| error.to_string())?;
    options.SetDestinationWidth(dest_w).map_err(|error| error.to_string())?;
    options.SetDestinationHeight(dest_h).map_err(|error| error.to_string())?;
    let stream = InMemoryRandomAccessStream::new().map_err(|error| error.to_string())?;
    page.RenderWithOptionsToStreamAsync(&stream, &options)
        .map_err(|error| error.to_string())?
        .join()
        .map_err(|error| error.to_string())?;
    let _ = page.Close();
    let encoded_size = stream.Size().map_err(|error| error.to_string())? as usize;
    stream.Seek(0).map_err(|error| error.to_string())?;
    let input = stream.GetInputStreamAt(0).map_err(|error| error.to_string())?;
    let reader = DataReader::CreateDataReader(&input).map_err(|error| error.to_string())?;
    reader
        .LoadAsync(encoded_size as u32)
        .map_err(|error| error.to_string())?
        .join()
        .map_err(|error| error.to_string())?;
    let mut encoded = vec![0u8; encoded_size];
    reader.ReadBytes(&mut encoded).map_err(|error| error.to_string())?;
    decode_page_image(&encoded)
}

fn decode_page_image(encoded: &[u8]) -> Result<PageBitmap, String> {
    if encoded.starts_with(b"\x89PNG") {
        return decode_png(encoded);
    }
    if encoded.starts_with(b"BM") {
        return decode_bmp(encoded);
    }
    Err("Windows did not return a bitmap for the label PDF.".into())
}

fn decode_png(encoded: &[u8]) -> Result<PageBitmap, String> {
    let decoder = png::Decoder::new(Cursor::new(encoded));
    let mut reader = decoder.read_info().map_err(|error| error.to_string())?;
    let mut buffer = vec![0; reader.output_buffer_size()];
    let info = reader.next_frame(&mut buffer).map_err(|error| error.to_string())?;
    let bytes = &buffer[..info.buffer_size()];
    let pixels = match info.color_type {
        png::ColorType::Rgba => rgba_to_bgra(bytes),
        png::ColorType::Rgb => rgb_to_bgra(bytes),
        _ => return Err("The rendered page used an unsupported image format.".into()),
    };
    Ok(PageBitmap {
        width: info.width as i32,
        height: info.height as i32,
        pixels,
    })
}

fn rgba_to_bgra(bytes: &[u8]) -> Vec<u8> {
    let mut pixels = Vec::with_capacity(bytes.len());
    for chunk in bytes.chunks_exact(4) {
        pixels.extend_from_slice(&[chunk[2], chunk[1], chunk[0], chunk[3]]);
    }
    pixels
}

fn rgb_to_bgra(bytes: &[u8]) -> Vec<u8> {
    let mut pixels = Vec::with_capacity(bytes.len() / 3 * 4);
    for chunk in bytes.chunks_exact(3) {
        pixels.extend_from_slice(&[chunk[2], chunk[1], chunk[0], 255]);
    }
    pixels
}

fn decode_bmp(encoded: &[u8]) -> Result<PageBitmap, String> {
    if encoded.len() < 54 {
        return Err("Windows returned an incomplete bitmap.".into());
    }
    let offset = u32::from_le_bytes(encoded[10..14].try_into().unwrap()) as usize;
    let width = i32::from_le_bytes(encoded[18..22].try_into().unwrap());
    let height_raw = i32::from_le_bytes(encoded[22..26].try_into().unwrap());
    let bit_count = u16::from_le_bytes(encoded[28..30].try_into().unwrap());
    if width <= 0 || bit_count != 32 || offset >= encoded.len() {
        return Err("Windows returned a bitmap this build cannot send to the printer.".into());
    }
    let height = height_raw.unsigned_abs() as i32;
    let row_bytes = (width as usize) * 4;
    let pixels_src = &encoded[offset..];
    let pixel_len = row_bytes * height as usize;
    let mut pixels = vec![0u8; pixel_len];
    if height_raw < 0 {
        pixels.copy_from_slice(&pixels_src[..pixel_len.min(pixels_src.len())]);
    } else {
        for row in 0..height as usize {
            let src = (height as usize - 1 - row) * row_bytes;
            let dest = row * row_bytes;
            pixels[dest..dest + row_bytes].copy_from_slice(&pixels_src[src..src + row_bytes]);
        }
    }
    Ok(PageBitmap { width, height, pixels })
}

fn win32_error(action: &str) -> String {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::GetLastError;
        let code = unsafe { GetLastError() };
        return format!("{action} (Windows error {code}).");
    }
    #[cfg(not(windows))]
    {
        format!("{action}.")
    }
}

/// Requested paper as portrait tenths of a millimetre (DEVMODE units). Orientation is applied
#[cfg(windows)]
fn driver_paper_forms(device: &[u16]) -> Vec<(u16, i32, i32)> {
    use std::ptr;
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::Storage::Xps::{DeviceCapabilitiesW, DC_PAPERS, DC_PAPERSIZE};
    unsafe {
        let count = DeviceCapabilitiesW(device.as_ptr(), ptr::null(), DC_PAPERS, ptr::null_mut(), ptr::null());
        if count <= 0 {
            return Vec::new();
        }
        let mut codes = vec![0u16; count as usize];
        let mut sizes = vec![POINT { x: 0, y: 0 }; count as usize];
        let got_codes =
            DeviceCapabilitiesW(device.as_ptr(), ptr::null(), DC_PAPERS, codes.as_mut_ptr(), ptr::null());
        let got_sizes = DeviceCapabilitiesW(
            device.as_ptr(),
            ptr::null(),
            DC_PAPERSIZE,
            sizes.as_mut_ptr().cast(),
            ptr::null(),
        );
        if got_codes != count || got_sizes != count {
            return Vec::new();
        }
        codes.into_iter().zip(sizes).map(|(code, size)| (code, size.x, size.y)).collect()
    }
}

fn submit_bitmap_to_driver(
    bitmap: &PageBitmap,
    printer_name: &str,
    width_in: f32,
    height_in: f32,
    copies: u32,
    orientation: Option<&str>,
) -> Result<i32, String> {
    submit_bitmap_to_driver_with_output(bitmap, printer_name, width_in, height_in, copies, orientation, None)
}

/// Same as `submit_bitmap_to_driver`, but `output_file` redirects the spooled job to a file
/// (used by the real-print tests so "Microsoft Print to PDF" writes without a Save dialog).
fn submit_bitmap_to_driver_with_output(
    bitmap: &PageBitmap,
    printer_name: &str,
    width_in: f32,
    height_in: f32,
    copies: u32,
    orientation: Option<&str>,
    output_file: Option<&std::path::Path>,
) -> Result<i32, String> {
    use std::ptr;
    use windows_sys::Win32::Graphics::Gdi::{
        CreateDCW, DeleteDC, GetDeviceCaps, StretchDIBits, BITMAPINFO, DEVMODEW, DIB_RGB_COLORS, DM_IN_BUFFER,
        DM_OUT_BUFFER, HORZRES, LOGPIXELSX, LOGPIXELSY, PHYSICALHEIGHT, PHYSICALWIDTH, SRCCOPY, VERTRES,
    };
    use windows_sys::Win32::Graphics::Printing::{
        ClosePrinter, DocumentPropertiesW, GetJobW, OpenPrinterW, JOB_INFO_1W,
    };
    use windows_sys::Win32::Storage::Xps::{EndDoc, EndPage, StartDocW, StartPage, DOCINFOW};

    const DM_ORIENTATION: u32 = 0x0000_0001;
    const DM_PAPERSIZE: u32 = 0x0000_0002;
    const DM_PAPERLENGTH: u32 = 0x0000_0004;
    const DM_PAPERWIDTH: u32 = 0x0000_0008;
    const DMORIENT_PORTRAIT: i16 = 1;
    const DMORIENT_LANDSCAPE: i16 = 2;
    const JOB_STATUS_ERROR: u32 = 0x0000_0002;
    const JOB_STATUS_OFFLINE: u32 = 0x0000_0020;
    const JOB_STATUS_PAPEROUT: u32 = 0x0000_0040;
    const JOB_STATUS_DELETED: u32 = 0x0000_0100;
    const JOB_STATUS_BLOCKED_DEVQ: u32 = 0x0000_0200;
    const JOB_STATUS_USER_INTERVENTION: u32 = 0x0000_0400;

    let driver = wide("WINSPOOL");
    let device = wide(printer_name);
    let document = wide("PostBus shipping label");
    let landscape = orientation
        .unwrap_or("portrait")
        .eq_ignore_ascii_case("landscape");
    let requested = portrait_tenths_mm(width_in, height_in);
    let forms = driver_paper_forms(&device);
    let paper = choose_paper(requested, &forms);
    crate::diagnostics::event(
        "paper_choice",
        serde_json::json!({
            "printer": printer_name,
            "requestedTenthsMm": [requested.0, requested.1],
            "code": paper.code,
            "chosenTenthsMm": [paper.width, paper.length],
            "driverForm": paper.driver_form,
            "exact": paper.exact,
        }),
    );

    unsafe {
        let mut printer_handle = ptr::null_mut();
        if OpenPrinterW(device.as_ptr() as *mut u16, &mut printer_handle, ptr::null()) == 0 {
            return Err(win32_error("Windows could not open the selected printer"));
        }

        let needed = DocumentPropertiesW(
            ptr::null_mut(),
            printer_handle,
            device.as_ptr() as *mut u16,
            ptr::null_mut(),
            ptr::null_mut(),
            0,
        );
        if needed <= 0 {
            ClosePrinter(printer_handle);
            return Err(win32_error("Windows could not read the printer paper settings"));
        }
        let mut devmode_bytes = vec![0u8; needed as usize];
        let devmode = devmode_bytes.as_mut_ptr() as *mut DEVMODEW;
        if DocumentPropertiesW(
            ptr::null_mut(),
            printer_handle,
            device.as_ptr() as *mut u16,
            devmode,
            ptr::null_mut(),
            DM_OUT_BUFFER,
        ) < 0
        {
            ClosePrinter(printer_handle);
            return Err(win32_error("Windows could not load the printer paper settings"));
        }
        (*devmode).dmFields |= DM_ORIENTATION | DM_PAPERSIZE;
        (*devmode).Anonymous1.Anonymous1.dmOrientation = if landscape {
            DMORIENT_LANDSCAPE
        } else {
            DMORIENT_PORTRAIT
        };
        let set_paper = |choice: &PaperChoice| {
            (*devmode).Anonymous1.Anonymous1.dmPaperSize = choice.code;
            if choice.code == 256 {
                // Custom size: only honoured by drivers that support DMPAPER_USER.
                (*devmode).dmFields |= DM_PAPERLENGTH | DM_PAPERWIDTH;
                (*devmode).Anonymous1.Anonymous1.dmPaperWidth = choice.width as i16;
                (*devmode).Anonymous1.Anonymous1.dmPaperLength = choice.length as i16;
            } else {
                // A named form: clear custom width/length so the driver uses the form itself.
                (*devmode).dmFields &= !(DM_PAPERLENGTH | DM_PAPERWIDTH);
                (*devmode).Anonymous1.Anonymous1.dmPaperWidth = 0;
                (*devmode).Anonymous1.Anonymous1.dmPaperLength = 0;
            }
            DocumentPropertiesW(
                ptr::null_mut(),
                printer_handle,
                device.as_ptr() as *mut u16,
                devmode,
                devmode,
                DM_IN_BUFFER | DM_OUT_BUFFER,
            ) >= 0
        };
        if !set_paper(&paper) {
            ClosePrinter(printer_handle);
            return Err(win32_error(
                "The printer driver rejected the requested paper size",
            ));
        }

        let mut dc = CreateDCW(driver.as_ptr(), device.as_ptr(), ptr::null(), devmode);
        // Retry the same paper once (transient failure), then, for a custom size that the driver
        // refuses outright, the closest form it has.
        for attempt in paper_attempts(paper, requested, &forms).into_iter().skip(1) {
            if !dc.is_null() {
                break;
            }
            if attempt == paper {
                std::thread::sleep(std::time::Duration::from_millis(500));
            } else {
                crate::diagnostics::event(
                    "paper_fallback",
                    serde_json::json!({
                        "printer": printer_name,
                        "requestedTenthsMm": [requested.0, requested.1],
                        "code": attempt.code,
                        "chosenTenthsMm": [attempt.width, attempt.length],
                    }),
                );
            }
            if set_paper(&attempt) {
                dc = CreateDCW(driver.as_ptr(), device.as_ptr(), ptr::null(), devmode);
            }
        }
        if dc.is_null() {
            ClosePrinter(printer_handle);
            return Err(win32_error("Windows could not open the selected printer driver"));
        }
        let mut info: DOCINFOW = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<DOCINFOW>() as i32;
        info.lpszDocName = document.as_ptr();
        let output_wide = output_file.map(|path| wide(&path.display().to_string()));
        if let Some(output) = output_wide.as_ref() {
            info.lpszOutput = output.as_ptr();
        }
        let job = StartDocW(dc, &info);
        if job <= 0 {
            DeleteDC(dc);
            ClosePrinter(printer_handle);
            return Err(win32_error("Windows did not accept the page for that printer"));
        }
        let area_w = GetDeviceCaps(dc, HORZRES as i32).max(1);
        let area_h = GetDeviceCaps(dc, VERTRES as i32).max(1);
        let dpi_x = GetDeviceCaps(dc, LOGPIXELSX as i32).max(96);
        let dpi_y = GetDeviceCaps(dc, LOGPIXELSY as i32).max(96);
        let physical_w = GetDeviceCaps(dc, PHYSICALWIDTH as i32);
        let physical_h = GetDeviceCaps(dc, PHYSICALHEIGHT as i32);
        if physical_w > 0 && physical_h > 0 {
            let actual_w = physical_w as f32 / dpi_x as f32;
            let actual_h = physical_h as f32 / dpi_y as f32;
            let off = |actual: f32, want: f32| (actual - want).abs() / want > 0.08;
            if off(actual_w, width_in) || off(actual_h, height_in) {
                crate::diagnostics::event(
                    "paper_mismatch",
                    serde_json::json!({
                        "printer": printer_name,
                        "requestedInches": [width_in, height_in],
                        "driverInches": [actual_w, actual_h],
                    }),
                );
            }
        }
        let (dest_x, dest_y, dest_w, dest_h) = fit_dest_rect(bitmap.width, bitmap.height, area_w, area_h);
        let mut header: BITMAPINFO = std::mem::zeroed();
        header.bmiHeader.biSize = std::mem::size_of_val(&header.bmiHeader) as u32;
        header.bmiHeader.biWidth = bitmap.width;
        header.bmiHeader.biHeight = -bitmap.height;
        header.bmiHeader.biPlanes = 1;
        header.bmiHeader.biBitCount = 32;
        for _ in 0..copies.max(1) {
            if StartPage(dc) <= 0 {
                let _ = EndDoc(dc);
                DeleteDC(dc);
                ClosePrinter(printer_handle);
                return Err(win32_error("Windows did not start a page on that printer"));
            }
            let drawn = StretchDIBits(
                dc,
                dest_x,
                dest_y,
                dest_w,
                dest_h,
                0,
                0,
                bitmap.width,
                bitmap.height,
                bitmap.pixels.as_ptr().cast(),
                &header,
                DIB_RGB_COLORS,
                SRCCOPY,
            );
            let page_ok = EndPage(dc) > 0;
            if drawn == 0 || !page_ok {
                let _ = EndDoc(dc);
                DeleteDC(dc);
                ClosePrinter(printer_handle);
                return Err(win32_error(
                    "Windows could not draw the label PDF on the selected printer driver",
                ));
            }
        }
        let doc_ok = EndDoc(dc) > 0;
        DeleteDC(dc);
        if !doc_ok {
            ClosePrinter(printer_handle);
            return Err(win32_error("Windows could not finish the print job"));
        }

        let mut needed_job = 0u32;
        GetJobW(printer_handle, job as u32, 1, ptr::null_mut(), 0, &mut needed_job);
        if needed_job > 0 {
            let mut job_buf = vec![0u8; needed_job as usize];
            if GetJobW(
                printer_handle,
                job as u32,
                1,
                job_buf.as_mut_ptr(),
                needed_job,
                &mut needed_job,
            ) != 0
            {
                let info = &*(job_buf.as_ptr() as *const JOB_INFO_1W);
                let failed = info.Status
                    & (JOB_STATUS_ERROR
                        | JOB_STATUS_OFFLINE
                        | JOB_STATUS_PAPEROUT
                        | JOB_STATUS_DELETED
                        | JOB_STATUS_BLOCKED_DEVQ
                        | JOB_STATUS_USER_INTERVENTION);
                if failed != 0 {
                    ClosePrinter(printer_handle);
                    return Err(format!(
                        "Windows accepted the document but the spooler reported an error (status {}).",
                        info.Status
                    ));
                }
            }
        }
        ClosePrinter(printer_handle);
        Ok(job)
    }
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(test)]
mod tests {
    /// Real print through the Windows spooler to "Microsoft Print to PDF".
    /// Run with: cargo test real_print -- --ignored --nocapture --test-threads=1
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn real_print_to_microsoft_print_to_pdf() {
        let dir = std::env::temp_dir().join("postbus-real-print");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // POSTBUS_TEST_LABEL_PDF=<path> prints a real label PDF instead of the built-in test page.
        let label = match std::env::var("POSTBUS_TEST_LABEL_PDF") {
            Ok(path) if !path.trim().is_empty() => std::path::PathBuf::from(path),
            _ => {
                let generated = dir.join("label.pdf");
                std::fs::write(&generated, crate::test_pdf::build_test_pdf()).unwrap();
                generated
            }
        };
        let cases: [(&str, u32, Option<&str>); 6] = [
            ("4x6", 1, None),
            ("A6", 1, None),
            ("A5", 1, None),
            ("A4", 1, None),
            ("A6", 1, Some("landscape")),
            ("4x6", 3, None),
        ];
        let mut failures = Vec::new();
        for (paper, copies, orientation) in cases {
            let name = format!("out-{paper}-{copies}-{}.pdf", orientation.unwrap_or("portrait"));
            let out = dir.join(&name);
            let started = std::time::Instant::now();
            let result = super::print_label_pdf_to_file(
                &label,
                "Microsoft Print to PDF",
                paper,
                copies,
                orientation,
                &out,
            );
            // The spooler writes asynchronously; wait for the file to settle.
            let mut size = 0;
            for _ in 0..60 {
                std::thread::sleep(std::time::Duration::from_millis(250));
                let now = std::fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
                if now > 0 && now == size {
                    break;
                }
                size = now;
            }
            let bytes = std::fs::read(&out).unwrap_or_default();
            let text = String::from_utf8_lossy(&bytes);
            let pages = text.matches("/Type /Page
").count() + text.matches("/Type /Page ").count()
                + text.matches("/Type/Page/").count() + text.matches("/Type/Page>").count();
            let media: Vec<&str> = text
                .match_indices("/MediaBox")
                .map(|(i, _)| &text[i..(i + 60).min(text.len())])
                .collect();
            println!(
                "{name}: result={result:?} bytes={} pages~{pages} media={:?} in {:?}",
                bytes.len(),
                media.first(),
                started.elapsed()
            );
            if result.is_err() || bytes.len() < 1000 || !bytes.starts_with(b"%PDF") {
                failures.push(name.clone());
            }
            // Expected page size in points (portrait w, h). "Microsoft Print to PDF" has its own
            // 4x6 form, so 4x6 must come out as 4x6, never as Letter.
            let expected = match paper {
                "A4" => (595.3, 841.9),
                "A5" => (419.5, 595.3),
                "4x6" => (288.0, 432.0),
                _ => (297.6, 419.5),
            };
            let expected = if orientation == Some("landscape") { (expected.1, expected.0) } else { expected };
            let media_ok = media.first().map_or(false, |m| {
                let nums: Vec<f32> = m
                    .trim_start_matches("/MediaBox")
                    .split(|c: char| !(c.is_ascii_digit() || c == '.'))
                    .filter_map(|part| part.parse().ok())
                    .collect();
                nums.len() >= 4 && (nums[2] - expected.0).abs() < 2.0 && (nums[3] - expected.1).abs() < 2.0
            });
            if !media_ok {
                failures.push(format!("{name} (page size, expected {expected:?})"));
            }
        }
        println!("output folder: {}", dir.display());
        assert!(failures.is_empty(), "failed cases: {failures:?}");
    }

    /// Real print through the spooler to a classic (v3) driver queue, for CI runners where the
    /// v4 "Microsoft Print to PDF" driver cannot open a device context (Windows Server, no
    /// desktop session). POSTBUS_TEST_PRINTER names the queue (default PostBusTest).
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn real_print_to_test_queue() {
        let printer = std::env::var("POSTBUS_TEST_PRINTER").unwrap_or_else(|_| "PostBusTest".into());
        let dir = std::env::temp_dir().join("postbus-real-print-queue");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let label = dir.join("label.pdf");
        std::fs::write(&label, crate::test_pdf::build_test_pdf()).unwrap();
        let mut failures = Vec::new();
        let forms = super::driver_paper_forms(&super::wide(&printer));
        println!("driver forms: {} (4x6 choice: {:?})", forms.len(), crate::print_pdf::choose_paper((1016, 1524), &forms));
        for (paper, copies, orientation) in [("A4", 1, None), ("4x6", 1, None), ("A6", 2, Some("landscape")), ("4x6", 3, None)] {
            let out = dir.join(format!("out-{paper}-{copies}-{}.prn", orientation.unwrap_or("portrait")));
            let result = super::print_label_pdf_to_file(&label, &printer, paper, copies, orientation, &out);
            let mut size = 0;
            for _ in 0..60 {
                std::thread::sleep(std::time::Duration::from_millis(250));
                let now = std::fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
                if now > 0 && now == size {
                    break;
                }
                size = now;
            }
            let bytes = std::fs::read(&out).unwrap_or_default();
            println!("{paper} x{copies} {orientation:?}: result={result:?} bytes={}", bytes.len());
            if result.is_err() || bytes.is_empty() {
                failures.push(format!("{paper} x{copies}"));
            }
        }
        assert!(failures.is_empty(), "failed cases: {failures:?}");
    }
}
