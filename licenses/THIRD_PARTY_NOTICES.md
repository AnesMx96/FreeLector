# Third-party notices

FreeLector is licensed under GNU AGPL version 3 or later. This directory contains notices for source/binary components currently selected for the forensic module. Preserve these files when redistributing the app.

| Component | Version | License | Upstream |
|---|---:|---|---|
| pdf.js (`pdfjs-dist`) | see `package-lock.json` | Apache-2.0 | https://github.com/mozilla/pdf.js |
| qpdf-WASM wrapper | 0.1.0 | MIT | https://github.com/arshad-shah/qpdf-wasm |
| qpdf core | 12.2.0 (pinned by wrapper source lock) | Apache-2.0 | https://github.com/qpdf/qpdf |
| zlib | 1.3.1 (qpdf-WASM build) | zlib | https://github.com/madler/zlib |
| libjpeg-turbo | 3.1.0 (qpdf-WASM build) | BSD/IJG | https://github.com/libjpeg-turbo/libjpeg-turbo |
| MuPDF.js | 1.28.6 | AGPL-3.0-or-later | https://github.com/ArtifexSoftware/mupdf.js |

The qpdf-WASM distribution's bundled third-party notice is preserved in `qpdf-wasm-THIRD_PARTY_LICENSES.txt`. MuPDF's upstream license is preserved in `mupdf-AGPL-3.0.txt`.

See the release assets for npm and Cargo dependency inventories and license files collected from installed packages. They are not a complete inventory of system libraries or a legal review. See package-lock.json and src-tauri/Cargo.lock for the pinned versions.
