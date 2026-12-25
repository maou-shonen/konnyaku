//! API keys, kept in the Windows Credential Manager, which encrypts them for the current Windows user.

use std::ptr::null_mut;
use tauri::AppHandle;
use windows::{
    core::{Result, HSTRING, PWSTR},
    Win32::{Foundation::ERROR_NOT_FOUND, Security::Credentials::*},
};

/// An unknown key reads as empty.
fn read(target: &str) -> Result<String> {
    let mut found = null_mut();
    unsafe {
        match CredReadW(&HSTRING::from(target), CRED_TYPE_GENERIC, None, &mut found) {
            Err(e) if e.code() == ERROR_NOT_FOUND.to_hresult() => return Ok(String::new()),
            result => result?,
        }
        let bytes = std::slice::from_raw_parts((*found).CredentialBlob, (*found).CredentialBlobSize as usize);
        let key = String::from_utf8_lossy(bytes).into_owned();
        CredFree(found.cast());
        Ok(key)
    }
}

/// An empty key is removed.
fn write(target: &str, key: &str) -> Result<()> {
    let target = HSTRING::from(target);
    if key.is_empty() {
        return match unsafe { CredDeleteW(&target, CRED_TYPE_GENERIC, None) } {
            Err(e) if e.code() == ERROR_NOT_FOUND.to_hresult() => Ok(()),
            result => result,
        };
    }
    let credential = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: PWSTR(target.as_ptr().cast_mut()),
        CredentialBlobSize: key.len() as u32,
        CredentialBlob: key.as_ptr().cast_mut(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        ..Default::default()
    };
    unsafe { CredWriteW(&credential, 0) }
}

fn target(app: &AppHandle, name: &str) -> std::result::Result<String, String> {
    if !["deeplKey", "aiKey"].contains(&name) {
        return Err(format!("沒有這個金鑰：{name}"));
    }
    Ok(format!("{}/{name}", app.package_info().name))
}

#[tauri::command]
pub fn load_key(app: AppHandle, name: String) -> std::result::Result<String, String> {
    read(&target(&app, &name)?).map_err(|e| e.message())
}

#[tauri::command]
pub fn save_key(app: AppHandle, name: String, value: String) -> std::result::Result<(), String> {
    write(&target(&app, &name)?, &value).map_err(|e| e.message())
}

#[test]
fn keys_survive_and_can_be_removed() {
    let target = format!("Konnyaku unit test/{}", std::process::id());
    assert_eq!(read(&target).unwrap(), "");
    write(&target, "first").unwrap();
    write(&target, "second 金鑰").unwrap();
    assert_eq!(read(&target).unwrap(), "second 金鑰");
    write(&target, "").unwrap();
    assert_eq!(read(&target).unwrap(), "");
    write(&target, "").unwrap();
}
