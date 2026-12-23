# FreeLector

Lee, anota y convierte documentos desde el escritorio. Antes de compartir un archivo, puedes revisar qué información contiene y guardar una copia con los cambios que elijas.

**[Descargar para Windows x64](https://github.com/AnesMx96/FreeLector/releases/download/v0.1.4/FreeLector-0.1.4-Setup.exe)** · [Ejecutable sin instalación](https://github.com/AnesMx96/FreeLector/releases/download/v0.1.4/FreeLector-0.1.4.exe) · [Guía ilustrada](docs/guia.md) · [Todas las versiones](https://github.com/AnesMx96/FreeLector/releases)

![FreeLector con el PDF Cuaderno de mareas abierto y las herramientas de anotación visibles](docs/capturas/lector.png)

## Empezar en Windows

1. Elige el **instalador** si quieres instalar FreeLector en el equipo. Si prefieres probarlo directamente, descarga el **ejecutable**. Solo necesitas uno.
2. Abre FreeLector, pulsa **Añadir documentos** y elige un archivo. También puedes arrastrarlo a la ventana.
3. Pulsa su portada para leerlo. El icono del escudo abre **Peritaje y Privacidad**.

La versión 0.1.4 incluye la interfaz. Puedes usarla sin cuenta, sin terminal y sin iniciar un servidor. Windows necesita [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/). Los ejecutables no tienen firma digital. Si Windows muestra un aviso de editor desconocido, comprueba el origen y [verifica la descarga](docs/guia.md#verificar-la-descarga).

**Plataformas.** Esta publicación incluye binarios de Windows x64. Para Linux, incluido Arch, y macOS se ofrece el [código fuente con instrucciones de compilación](CONTRIBUTING.md). Esas plataformas aún no están verificadas en esta versión.

## Prueba de dos minutos

Descarga **[Cuaderno de mareas.pdf](https://raw.githubusercontent.com/AnesMx96/FreeLector/main/docs/ejemplos/Cuaderno%20de%20mareas.pdf)**. Es una página ilustrada con dos datos ficticios. El campo de autor contiene *Ada Costa* y al pie de la página aparece `costa@example.org`.

1. Abre el PDF y pulsa **Peritaje y Privacidad → Analizar PDF**. Busca el autor en la estructura interna.
2. En **Limpiar y tapar**, elige **Quitar mis datos personales (metadatos)**.
3. Pulsa **Preparar copia sin metadatos** y revisa la vista previa.
4. Pulsa **Crear copia sin metadatos → Descargar copia**. Elige una carpeta y espera a que aparezca **✓ Guardado**.
5. Importa la copia con otro nombre y vuelve a analizarla. El autor habrá desaparecido. El correo seguirá a la vista porque forma parte de la página.

Para quitar también el correo, abre **esa copia** y sigue el [ejercicio de censura](docs/guia.md#ocultar-un-correo-visible).

![Panel de análisis con los metadatos del ejemplo, la página y los hallazgos](docs/capturas/analisis.png)

## Qué puedes hacer

| Quiero… | Dónde empezar |
| --- | --- |
| Organizar apuntes y libros | [Biblioteca](docs/guia.md#biblioteca). Busca por nombre, filtra por formato o cambia el título. |
| Estudiar un PDF | [Lectura y anotaciones](docs/guia.md#lectura-y-anotaciones). Resalta, subraya, tacha, dibuja o añade notas. |
| Leer un EPUB | Usa el índice, cambia el tamaño de letra y consulta el progreso. |
| Pasar un archivo a otro formato | [Convertir formato](docs/guia.md#convertir-formatos). Comprueba el destino antes de actualizar la entrada de la biblioteca. |
| Revisar información oculta | [Analizar](docs/guia.md#entender-el-analisis). Examina metadatos, capas, formularios y otros elementos del PDF. |
| Preparar una copia para enviar | [Limpiar y tapar](docs/guia.md#limpiar-y-tapar). Elimina metadatos, oculta texto o aplana páginas. |
| Marcar o restringir una copia | [Marcar y proteger](docs/guia.md#marcar-y-proteger). Añade una marca de agua o una contraseña. |
| Comparar resultados | [Comprobar y certificar](docs/guia.md#comprobar-y-certificar). Consulta la puntuación, genera un justificante JSON o prueba el laboratorio. |

### Formatos de lectura

PDF · EPUB · Word DOCX · Markdown · TXT y LOG · HTML · PNG, JPEG, GIF, WebP, BMP, SVG y AVIF. Las herramientas de edición y análisis varían según el tipo de archivo.

> **Antes de compartir.** La biblioteca y las anotaciones se guardan en el dispositivo. Conserva los originales aparte. Una limpieza puede dejar fechas, imágenes u otros datos identificativos. Revisa la copia final y su informe antes de enviarlos.

## Para quienes desarrollan

FreeLector usa React y TypeScript para la interfaz, IndexedDB para la biblioteca y Rust con Tauri 2 para la aplicación de escritorio. PDF.js, MuPDF y qpdf participan en la lectura y el tratamiento de PDF.

- [Instalar el entorno, entender el flujo de datos y ejecutar las pruebas](CONTRIBUTING.md)
- [Pruebas, versiones y limitaciones de 0.1.4](docs/version-0.1.4.md)
- [Comunicar un error o proponer una mejora](https://github.com/AnesMx96/FreeLector/issues/new)

Software libre bajo [GNU AGPL v3 o posterior](LICENSE). Consulta los [avisos de terceros](licenses/THIRD_PARTY_NOTICES.md) y los inventarios adjuntos a la [publicación](https://github.com/AnesMx96/FreeLector/releases/tag/v0.1.4).
