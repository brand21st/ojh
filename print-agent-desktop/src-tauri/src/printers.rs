use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrinterInfo {
    pub local_id: String,
    pub name: String,
    pub port: String,
    pub connection_type: ConnectionType,
    pub status: PrinterStatus,
    pub is_default: bool,
    /// Windows does not tell us whether the driver accepts PDF bytes.
    pub supports_pdf: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum ConnectionType {
    USB,
    NETWORK,
    UNKNOWN,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum PrinterStatus {
    #[serde(rename = "ready")]
    Ready,
    #[serde(rename = "offline")]
    Offline,
    UNKNOWN,
}

pub fn classify_port(port: &str) -> ConnectionType {
    let port = port.trim().to_ascii_uppercase();
    if port.is_empty() {
        return ConnectionType::UNKNOWN;
    }
    if port.contains("USB") {
        return ConnectionType::USB;
    }
    if port.starts_with("IP_")
        || port.starts_with("\\\\")
        || port.contains("WSD")
        || port.contains("TCP")
        || port.starts_with("HTTP")
        || port.starts_with("IPP")
        || port.starts_with("DNSSD")
        || port.starts_with("SOCKET")
        || port.starts_with("LPD")
        || port.starts_with("SMB")
    {
        return ConnectionType::NETWORK;
    }
    ConnectionType::UNKNOWN
}

pub fn classify_status(status_bits: u32, attributes: u32) -> PrinterStatus {
    const OFFLINE: u32 = 0x0000_0080;
    const WORK_OFFLINE: u32 = 0x0000_0400;
    if status_bits & OFFLINE != 0 || attributes & WORK_OFFLINE != 0 {
        return PrinterStatus::Offline;
    }
    if status_bits == 0 {
        return PrinterStatus::Ready;
    }
    PrinterStatus::UNKNOWN
}

pub fn is_windows_default(attributes: u32) -> bool {
    const DEFAULT: u32 = 0x0000_0004;
    attributes & DEFAULT != 0
}

pub fn local_id(name: &str, port: &str) -> String {
    format!("{port}|{name}")
}

pub fn normalize(name: &str, port: &str, status_bits: u32, attributes: u32) -> Option<PrinterInfo> {
    let name = name.trim();
    if name.is_empty() {
        return None;
    }
    let port = port.trim();
    Some(PrinterInfo {
        local_id: local_id(name, port),
        connection_type: classify_port(port),
        status: classify_status(status_bits, attributes),
        is_default: is_windows_default(attributes),
        supports_pdf: None,
        name: name.to_string(),
        port: port.to_string(),
    })
}

/// Builds the printer list from CUPS command output (run with `LC_ALL=C`):
/// `lpstat -e` (queue names), `lpstat -d` (default), `lpstat -v` (device URIs) and
/// `lpstat -p` (enabled/disabled). The CUPS queue name is what `lp -d` takes.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn parse_lpstat(destinations: &str, default: &str, devices: &str, status: &str) -> Vec<PrinterInfo> {
    let default_name = default
        .lines()
        .find_map(|line| line.trim().strip_prefix("system default destination:"))
        .map(str::trim)
        .unwrap_or("");
    let mut printers: Vec<PrinterInfo> = destinations
        .lines()
        .map(str::trim)
        // `lpstat -e` also lists instances as "queue/instance"; they print to the same queue.
        .filter(|queue| !queue.is_empty() && !queue.contains('/'))
        .map(|queue| {
            let port = devices
                .lines()
                .find_map(|line| {
                    let rest = line.trim().strip_prefix("device for ")?;
                    let (name, uri) = rest.split_once(':')?;
                    (name.trim() == queue).then(|| uri.trim().to_string())
                })
                .unwrap_or_default();
            let state = status.lines().find(|line| {
                let mut words = line.split_whitespace();
                words.next() == Some("printer") && words.next() == Some(queue)
            });
            let status = match state {
                Some(line) if line.contains("disabled") => PrinterStatus::Offline,
                Some(line) if line.contains("is idle") || line.contains("now printing") => PrinterStatus::Ready,
                _ => PrinterStatus::UNKNOWN,
            };
            PrinterInfo {
                local_id: local_id(queue, &port),
                name: queue.to_string(),
                connection_type: classify_port(&port),
                status,
                is_default: queue == default_name,
                supports_pdf: None,
                port,
            }
        })
        .collect();
    printers.dedup_by(|a, b| a.name == b.name);
    printers
}

#[derive(Debug)]
pub enum EnumProbe {
    Empty,
    Buffer,
}

const ERROR_INSUFFICIENT_BUFFER: u32 = 122;

pub fn interpret_enum_printers_probe(ok: i32, needed: u32, last_error: u32) -> Result<EnumProbe, String> {
    if needed > 0 {
        return Ok(EnumProbe::Buffer);
    }
    if ok == 0 && last_error != 0 && last_error != ERROR_INSUFFICIENT_BUFFER {
        return Err(format!(
            "Windows could not list installed printers (error {last_error})."
        ));
    }
    Ok(EnumProbe::Empty)
}

pub fn resolve_printer<'a>(
    printers: &'a [PrinterInfo],
    printer_name: &str,
    preferred_local_id: Option<&str>,
) -> Result<&'a PrinterInfo, String> {
    let name = printer_name.trim();
    if name.is_empty() {
        return Err("Choose a printer first.".into());
    }
    let matches: Vec<&'a PrinterInfo> = printers.iter().filter(|printer| printer.name == name).collect();
    if matches.is_empty() {
        return Err("That printer is not installed on this computer.".into());
    }
    let chosen = if let Some(local_id) = preferred_local_id.map(str::trim).filter(|value| !value.is_empty()) {
        matches
            .iter()
            .copied()
            .find(|printer| printer.local_id == local_id)
            .or_else(|| if matches.len() == 1 { Some(matches[0]) } else { None })
    } else if matches.len() == 1 {
        Some(matches[0])
    } else {
        None
    };
    let Some(printer) = chosen else {
        return Err(
            "Multiple printers share that name. Select the printer again in the Print Agent.".into(),
        );
    };
    if printer.status == PrinterStatus::Offline {
        return Err("The selected printer is offline or unavailable.".into());
    }
    Ok(printer)
}

#[allow(dead_code)]
pub fn saved_selection<'a>(
    printers: &'a [PrinterInfo],
    saved_name: Option<&str>,
    saved_local_id: Option<&str>,
) -> Option<&'a PrinterInfo> {
    if let Some(local_id) = saved_local_id.map(str::trim).filter(|value| !value.is_empty()) {
        if let Some(printer) = printers.iter().find(|printer| printer.local_id == local_id) {
            return Some(printer);
        }
    }
    let name = saved_name.map(str::trim).filter(|value| !value.is_empty())?;
    let matches: Vec<&'a PrinterInfo> = printers.iter().filter(|printer| printer.name == name).collect();
    if matches.len() == 1 {
        Some(matches[0])
    } else {
        None
    }
}

#[cfg(windows)]
pub fn list_installed_printers() -> Result<Vec<PrinterInfo>, String> {
    use std::ptr;
    use windows_sys::Win32::Foundation::GetLastError;
    use windows_sys::Win32::Graphics::Printing::{
        EnumPrintersW, PRINTER_ENUM_CONNECTIONS, PRINTER_ENUM_LOCAL, PRINTER_INFO_2W,
    };

    unsafe {
        let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
        let mut needed = 0u32;
        let mut returned = 0u32;
        let probe = EnumPrintersW(
            flags,
            ptr::null(),
            2,
            ptr::null_mut(),
            0,
            &mut needed,
            &mut returned,
        );
        let last_error = GetLastError();
        match interpret_enum_printers_probe(probe, needed, last_error)? {
            EnumProbe::Empty => return Ok(Vec::new()),
            EnumProbe::Buffer => {}
        }
        let mut buffer = vec![0u8; needed as usize];
        let mut ok = EnumPrintersW(
            flags,
            ptr::null(),
            2,
            buffer.as_mut_ptr(),
            needed,
            &mut needed,
            &mut returned,
        );
        if ok == 0 && GetLastError() == ERROR_INSUFFICIENT_BUFFER {
            buffer.resize(needed as usize, 0);
            ok = EnumPrintersW(
                flags,
                ptr::null(),
                2,
                buffer.as_mut_ptr(),
                needed,
                &mut needed,
                &mut returned,
            );
        }
        if ok == 0 {
            return Err(format!(
                "Windows could not list installed printers (error {}).",
                GetLastError()
            ));
        }
        let rows = std::slice::from_raw_parts(
            buffer.as_ptr() as *const PRINTER_INFO_2W,
            returned as usize,
        );
        let mut printers = Vec::with_capacity(rows.len());
        for row in rows {
            let name = wide_to_string(row.pPrinterName);
            let port = wide_to_string(row.pPortName);
            if let Some(printer) = normalize(&name, &port, row.Status, row.Attributes) {
                printers.push(printer);
            }
        }
        printers.sort_by(|left, right| left.name.to_lowercase().cmp(&right.name.to_lowercase()));
        Ok(printers)
    }
}

#[cfg(target_os = "macos")]
pub fn list_installed_printers() -> Result<Vec<PrinterInfo>, String> {
    let destinations = crate::print_macos::cups_output("lpstat", &["-e"])
        .map_err(|error| format!("This Mac could not list installed printers ({error})."))?;
    if destinations.trim().is_empty() {
        return Ok(Vec::new());
    }
    let default = crate::print_macos::cups_output("lpstat", &["-d"]).unwrap_or_default();
    let devices = crate::print_macos::cups_output("lpstat", &["-v"]).unwrap_or_default();
    let status = crate::print_macos::cups_output("lpstat", &["-p"]).unwrap_or_default();
    let mut printers = parse_lpstat(&destinations, &default, &devices, &status);
    printers.sort_by(|left, right| left.name.to_lowercase().cmp(&right.name.to_lowercase()));
    Ok(printers)
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn list_installed_printers() -> Result<Vec<PrinterInfo>, String> {
    Err("Printer discovery is not available on this system.".into())
}

#[cfg(windows)]
fn wide_to_string(ptr: *mut u16) -> String {
    if ptr.is_null() {
        return String::new();
    }
    unsafe {
        let mut len = 0usize;
        while *ptr.add(len) != 0 {
            len += 1;
            if len > 1024 {
                break;
            }
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len))
    }
}

#[cfg(test)]
mod tests {
    use super::{
        classify_port, classify_status, interpret_enum_printers_probe, normalize, resolve_printer,
        saved_selection, ConnectionType, EnumProbe, PrinterStatus,
    };

    #[test]
    fn usb_ports_are_marked_usb() {
        assert_eq!(classify_port("USB001"), ConnectionType::USB);
        assert_eq!(classify_port(" usb002 "), ConnectionType::USB);
    }

    #[test]
    fn network_ports_are_marked_network() {
        assert_eq!(classify_port("IP_192.168.1.20"), ConnectionType::NETWORK);
        assert_eq!(classify_port("\\\\server\\printer"), ConnectionType::NETWORK);
        assert_eq!(classify_port("WSD-123"), ConnectionType::NETWORK);
    }

    #[test]
    fn unknown_ports_stay_unknown() {
        assert_eq!(classify_port(""), ConnectionType::UNKNOWN);
        assert_eq!(classify_port("LPT1:"), ConnectionType::UNKNOWN);
    }

    #[test]
    fn idle_spooler_status_is_ready_and_other_bits_stay_unknown() {
        assert_eq!(classify_status(0, 0), PrinterStatus::Ready);
        assert_eq!(classify_status(0x80, 0), PrinterStatus::Offline);
        assert_eq!(classify_status(0, 0x400), PrinterStatus::Offline);
        assert_eq!(classify_status(0x2, 0), PrinterStatus::UNKNOWN);
    }

    #[test]
    fn enum_probe_empty_list_is_ok_when_windows_reports_no_buffer() {
        assert!(matches!(interpret_enum_printers_probe(0, 0, 122).unwrap(), EnumProbe::Empty));
        assert!(matches!(interpret_enum_printers_probe(1, 0, 0).unwrap(), EnumProbe::Empty));
    }

    #[test]
    fn enum_probe_reports_windows_error_when_listing_fails() {
        let error = interpret_enum_printers_probe(0, 0, 5).unwrap_err();
        assert!(error.contains("error 5"));
    }

    #[test]
    fn resolve_printer_requires_exact_name_and_local_id_on_collision() {
        let left = normalize("Zebra", "USB001", 0, 0).unwrap();
        let right = normalize("Zebra", "USB002", 0, 0).unwrap();
        let printers = vec![left.clone(), right.clone()];
        assert_eq!(
            resolve_printer(&printers, "Zebra", Some(&left.local_id))
                .unwrap()
                .local_id,
            left.local_id
        );
        let missing = resolve_printer(&printers, "Missing", None).unwrap_err();
        assert!(missing.contains("not installed"));
        let collision = resolve_printer(&printers, "Zebra", None).unwrap_err();
        assert!(collision.contains("Multiple printers share that name"));
        assert!(!missing.contains("Windows") && !collision.contains("Windows"));
        let offline = normalize("Zebra", "USB001", 0x80, 0).unwrap();
        assert!(resolve_printer(&[offline], "Zebra", None)
            .unwrap_err()
            .contains("offline"));
    }

    #[test]
    fn saved_selection_does_not_fall_back_to_another_queue() {
        let zebra = normalize("Zebra", "USB001", 0, 0).unwrap();
        let epson = normalize("Epson", "USB002", 0, 0x4).unwrap();
        let printers = vec![zebra.clone(), epson];
        assert!(saved_selection(&printers, Some("Gone"), None).is_none());
        assert_eq!(
            saved_selection(&printers, Some("Zebra"), Some(&zebra.local_id))
                .unwrap()
                .name,
            "Zebra"
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_returns_installed_queues_without_invented_pdf_support() {
        let printers = super::list_installed_printers().expect("windows printer enumeration");
        for printer in &printers {
            assert!(!printer.name.trim().is_empty());
            assert!(printer.supports_pdf.is_none());
            assert!(matches!(
                printer.connection_type,
                ConnectionType::USB | ConnectionType::NETWORK | ConnectionType::UNKNOWN
            ));
        }
    }

    const LPSTAT_E: &str = "HP_LaserJet\nTVS_LP46\n";
    const LPSTAT_D: &str = "system default destination: TVS_LP46\n";
    const LPSTAT_V: &str = "device for HP_LaserJet: ipp://192.168.1.20/ipp/print\ndevice for TVS_LP46: usb://TVS/LP46?serial=A1\n";
    const LPSTAT_P: &str = "printer HP_LaserJet disabled since Mon Dec  7 10:00:00 2026 -\n\treason unknown\nprinter TVS_LP46 is idle.  enabled since Mon Dec  7 10:00:00 2026\n";

    #[test]
    fn queue_name_is_used_for_lp_and_local_id() {
        let printers = super::parse_lpstat(LPSTAT_E, LPSTAT_D, LPSTAT_V, LPSTAT_P);
        assert_eq!(printers.len(), 2);
        assert_eq!(printers[0].name, "HP_LaserJet");
        assert_eq!(printers[0].port, "ipp://192.168.1.20/ipp/print");
        assert_eq!(printers[0].local_id, super::local_id("HP_LaserJet", "ipp://192.168.1.20/ipp/print"));
        assert_eq!(printers[0].connection_type, ConnectionType::NETWORK);
        assert_eq!(printers[1].name, "TVS_LP46");
        assert_eq!(printers[1].local_id, super::local_id("TVS_LP46", "usb://TVS/LP46?serial=A1"));
        assert_eq!(printers[1].connection_type, ConnectionType::USB);
    }

    #[test]
    fn default_printer_is_marked() {
        let printers = super::parse_lpstat(LPSTAT_E, LPSTAT_D, LPSTAT_V, LPSTAT_P);
        let defaults: Vec<&str> = printers.iter().filter(|p| p.is_default).map(|p| p.name.as_str()).collect();
        assert_eq!(defaults, vec!["TVS_LP46"]);
        let none = super::parse_lpstat(LPSTAT_E, "no system default destination\n", LPSTAT_V, LPSTAT_P);
        assert!(none.iter().all(|p| !p.is_default));
    }

    #[test]
    fn disabled_printer_is_offline_and_retryable() {
        let printers = super::parse_lpstat(LPSTAT_E, LPSTAT_D, LPSTAT_V, LPSTAT_P);
        assert_eq!(printers[0].status, PrinterStatus::Offline);
        assert_eq!(printers[1].status, PrinterStatus::Ready);
        let error = resolve_printer(&printers, "HP_LaserJet", None).unwrap_err();
        assert!(error.contains("offline"));
        assert!(crate::print_pdf::is_print_error_retryable(&error));
    }

    #[test]
    fn empty_cups_setup_lists_no_printers() {
        assert!(super::parse_lpstat("", "no system default destination\n", "", "").is_empty());
    }

    #[test]
    fn empty_names_are_dropped_and_pdf_support_is_not_invented() {
        assert!(normalize("  ", "USB001", 0, 0).is_none());
        let printer = normalize("Zebra", "USB001", 0, 0x4).unwrap();
        assert!(printer.is_default);
        assert_eq!(printer.connection_type, ConnectionType::USB);
        assert_eq!(printer.supports_pdf, None);
        assert_eq!(printer.local_id, "USB001|Zebra");
        assert_eq!(printer.port, "USB001");
    }
}
