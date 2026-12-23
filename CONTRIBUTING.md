# Contribuir a FreeLector

Para informar de un error, [abre una incidencia](https://github.com/AnesMx96/FreeLector/issues/new). Incluye versión de FreeLector, sistema, formato, pasos, resultado esperado y resultado real. Si importa el documento, crea un ejemplo ficticio que reproduzca el problema. No adjuntes documentos privados, claves ni informes sin revisar.

## Preparar el entorno

Para compilar necesitas Node.js y npm, Rust estable con Cargo y los [requisitos de Tauri 2 para tu plataforma](https://v2.tauri.app/start/prerequisites/). Las pruebas usan la carga de TypeScript de Node 24. En Windows necesitas las herramientas de C++ de Visual Studio y WebView2.

```sh
git clone https://github.com/AnesMx96/FreeLector.git
cd FreeLector
npm ci
npm run tauri dev
```

El comando de desarrollo inicia Vite en el puerto 1420 y abre la ventana de Tauri. La aplicación distribuida incluye la interfaz en el ejecutable. Para trabajar solo con la interfaz puedes usar `npm run dev`. En el navegador la descarga la gestiona el propio navegador.

## Seguir un documento por el código

1. [Library](src/components/Library.tsx) recibe los archivos. [library.ts](src/lib/library.ts) identifica el formato y guarda los datos en IndexedDB. Los almacenes `books`, `files` y `annotations` separan el catálogo, los bytes y las anotaciones.
2. [Reader](src/components/Reader.tsx) abre el [visor correspondiente](src/components/viewers). El [conversor](src/lib/convert.ts) transforma el contenido entre los formatos admitidos.
3. [ForensicsPanel](src/components/forensics/ForensicsPanel.tsx) coordina el análisis PDF. [OperationDesk](src/components/forensics/OperationDesk.tsx) separa preparación y creación. [GeneralForensicsPanel](src/components/forensics/GeneralForensicsPanel.tsx) aplica las operaciones compatibles con los demás formatos.
4. [SaveButton](src/components/forensics/SaveButton.tsx) envía los bytes y un nombre sugerido a [save_copy](src-tauri/src/lib.rs). Rust abre el diálogo, escribe un archivo temporal y lo mueve al destino. Solo confirma el guardado cuando concluye la escritura.

## Validar un cambio

Desde la raíz, ejecuta las comprobaciones pertinentes y anota los resultados en tu solicitud de cambios.

```sh
npm run build
node --test --test-isolation=none "tests/forensics/*.test.mjs"
cargo test --manifest-path src-tauri/Cargo.toml --lib --locked
node scripts/generate-forensics-fixtures.mjs --list
npm audit
```

El [inventario de muestras](src/lib/forensics/test-corpus/README.md) explica qué comprueba cada PDF sintético. Para repetir la prueba de descarga, abre el [PDF de ejemplo](docs/ejemplos/Cuaderno%20de%20mareas.pdf) en el lector de un perfil de prueba y usa [el guion de Playwright CLI](tests/forensics/descarga.playwright.js) con la sesión conectada.

```sh
playwright-cli run-code --filename=tests/forensics/descarga.playwright.js
```

Comprueba también el diálogo nativo. Cancela el primer guardado, vuelve a pulsar el botón, guarda en otra carpeta y abre la copia. Revisa el texto, los metadatos y el archivo original.

## Compilar un instalador

En Windows x64 ejecuta `npm run tauri build -- --bundles nsis`. El instalador aparece en `src-tauri/target/release/bundle/nsis/`. En otros sistemas, `npm run tauri build` usa las herramientas disponibles para esa plataforma. Documenta el sistema probado y las limitaciones. Conserva los archivos de bloqueo y los avisos de licencia al redistribuir.
