# FreeLector 0.1.4 · Windows x64

[Descargar la versión](https://github.com/AnesMx96/FreeLector/releases/tag/v0.1.4) · [Guía de uso](guia.md) · [Compilar desde el código](../CONTRIBUTING.md)

## Qué incluye

Esta versión reúne la biblioteca local, siete grupos de formatos, anotaciones PDF, conversión, análisis de privacidad y creación de copias. El diálogo de Windows permite elegir el destino. La confirmación animada aparece después de escribir el archivo. Cambiar opciones invalida la descarga anterior.

La resolución de `@xmldom/xmldom` para epub.js se ha fijado en 0.8.15. El lector EPUB se probó de nuevo con un libro de ejemplo.

## Verificación realizada

| Comprobación | Resultado |
| --- | --- |
| Instalación limpia de dependencias con `npm ci` y compilación web con `npm run build` | Correctas. Vite avisó del tamaño de módulos y de módulos de Node externalizados. |
| `npm audit` | 0 alertas en el árbol npm analizado al preparar la versión. No cubre el código Rust ni sustituye una revisión de seguridad. |
| Pruebas de Node y Rust | 7 de 7 en Node y 1 de 1 en Rust. |
| `npm run tauri build -- --bundles nsis` | Ejecutable e instalador de Windows x64 generados. Se probó el ejecutable en WebView2 con una biblioteca aislada. |
| Prueba de interfaz [descarga.playwright.js](../tests/forensics/descarga.playwright.js) | Correcta al cambiar de tarea, preparar otra copia, editar una marca y deshacer. |
| [Cuaderno de mareas](ejemplos/Cuaderno%20de%20mareas.pdf) | Tras limpiar, autor y título vacíos. Se conservó la fecha de modificación. PyMuPDF devolvió el mismo texto y los mismos píxeles que el original. |
| Censura del correo | La copia cubrió toda la línea y dejó de tener texto seleccionable. Aparecieron nuevos campos de productor y fecha de creación. |
| Lectura EPUB | El texto de prueba se mostró. WebView2 registró una restricción de `unload` de epub.js. PDF.js avisó de `standardFontDataUrl`. No se observaron solicitudes de red fallidas en el recorrido. |

## Alcance

No se ha verificado el instalador en una máquina limpia, la firma con claves propias, cada combinación de conversión ni una compilación en Linux o macOS. El laboratorio tiene límites de tamaño y resolución. La aplicación no garantiza el anonimato de un documento.

## Dependencias

La versión usa React 19.3.1, Vite 8.4.4, Tauri 2.13.1, PDF.js 6.5.438, epub.js 0.3.93 y MuPDF.js 1.28.6. Consulta [package-lock.json](../package-lock.json), [Cargo.lock](../src-tauri/Cargo.lock) y los [avisos de terceros](../licenses/THIRD_PARTY_NOTICES.md).

Se adjuntan un inventario CycloneDX de npm, metadatos de paquetes Cargo para Windows y un ZIP de licencias encontradas en los paquetes. Los inventarios pueden incluir herramientas de compilación y dependencias opcionales. No constituyen un análisis exhaustivo del binario ni de los componentes del sistema.
