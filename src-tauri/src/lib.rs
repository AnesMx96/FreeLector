use percent_encoding::percent_decode_str;
use std::{io::Write, path::Path};
use tauri::ipc::{InvokeBody, Request};
use tauri_plugin_dialog::DialogExt;

fn write_copy(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    // Solo sustituir el destino cuando la copia esté escrita por completo.
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().unwrap_or(Path::new(".")))?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    temp.persist(path)?;
    Ok(())
}

#[tauri::command]
async fn save_copy(window: tauri::WebviewWindow, request: Request<'_>) -> Result<Option<String>, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Se esperaba un archivo binario.".into());
    };
    if bytes.is_empty() {
        return Err("El archivo está vacío.".into());
    }
    let encoded = request.headers().get("x-file-name")
        .and_then(|v| v.to_str().ok()).ok_or("Falta el nombre de archivo.")?;
    let name = percent_decode_str(encoded).decode_utf8().map_err(|_| "Nombre incorrecto.")?;
    if name.contains(['/', '\\', ':', '\0']) {
        return Err("Nombre de archivo incorrecto.".into());
    }
    let ext = Path::new(name.as_ref()).extension().and_then(|s| s.to_str())
        .filter(|s| s.chars().all(|c| c.is_ascii_alphanumeric())).ok_or("Falta la extensión.")?;
    // El frontend solo propone un nombre. La ruta la elige el usuario.
    let Some(file) = window.dialog().file().set_parent(&window)
        .add_filter(ext.to_uppercase(), &[ext]).set_file_name(name.as_ref()).blocking_save_file()
    else { return Ok(None) };
    let path = file.into_path().map_err(|e| e.to_string())?;
    write_copy(&path, bytes).map_err(|e| e.to_string())?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![save_copy])
        .run(tauri::generate_context!())
        .expect("error while running FreeLector");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_exact_bytes_and_leaves_no_temporary_files() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("Copia con ñ.pdf");
        std::fs::write(&file, b"anterior").unwrap();
        let data = b"%PDF-1.7\n\0\xff";
        write_copy(&file, data).unwrap();
        assert_eq!(std::fs::read(file).unwrap(), data);
        assert!(write_copy(&dir.path().join("ausente/copia.pdf"), data).is_err());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
