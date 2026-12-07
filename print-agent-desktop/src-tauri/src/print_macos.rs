//! macOS printing through CUPS (`lpstat`, `lpoptions`, `lp`).

use std::path::Path;

use crate::print_pdf::PrintResult;

pub fn print_test_pdf(
    _directory: &Path,
    _printer_name: &str,
    _preferred_local_id: Option<&str>,
) -> Result<PrintResult, String> {
    Err("Printing on this Mac is not ready yet.".into())
}

pub fn print_label_pdf(
    _pdf_path: &Path,
    _printer_name: &str,
    _paper_size: &str,
    _copies: u32,
    _orientation: Option<&str>,
    _preferred_local_id: Option<&str>,
) -> Result<i32, String> {
    Err("Printing on this Mac is not ready yet.".into())
}
