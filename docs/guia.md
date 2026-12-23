# Guía de FreeLector

[Inicio](../README.md) · [Descargas](https://github.com/AnesMx96/FreeLector/releases/latest) · [PDF para practicar](ejemplos/Cuaderno%20de%20mareas.pdf)

Esta guía sigue un documento desde su entrada en la biblioteca hasta la entrega de una copia. Usa **Cuaderno de mareas** para probar los pasos sin exponer información personal.

## Biblioteca

Pulsa **Añadir documentos** o arrastra archivos a la ventana. FreeLector guarda una copia local en el perfil de la aplicación. Puedes volver a abrirla desde la biblioteca aunque muevas el archivo de origen. Si cambias el original en otra aplicación, vuelve a importarlo para trabajar con la nueva versión.

![Biblioteca con documentos de cinco formatos, filtros y búsqueda](capturas/biblioteca.png)

- Escribe parte del título o del nombre del archivo en el buscador. Pulsa un formato para filtrar y **Todos** para volver al catálogo.
- Abre un documento desde su portada. Los que has utilizado recientemente aparecen primero.
- Puedes cambiar el título de la ficha sin renombrar el archivo de tu carpeta.
- Al eliminar una entrada, también se borran sus anotaciones locales. Conserva una copia independiente de los documentos importantes.

## Lectura y anotaciones

En un PDF, usa el número de página, las flechas y los controles de zoom. En la barra superior puedes seleccionar texto, resaltarlo, subrayarlo o tacharlo. También puedes hacer un dibujo a mano alzada y añadir notas.

**Prueba rápida.** Dibuja un círculo sobre el sol del ejemplo, vuelve a la biblioteca y abre el PDF. El círculo reaparece porque se guarda junto a la ficha. Abrir el archivo original desde otro programa no mostrará ese dibujo.

> Una anotación negra puede ocultar algo a simple vista. Para retirar información de una copia utiliza **Limpiar y tapar**.

| Formato | Qué puedes hacer |
| --- | --- |
| PDF | Leer por páginas, ampliar, seleccionar texto disponible y anotar. La apertura de PDF con contraseña aún no está admitida. |
| EPUB | Recorrer capítulos desde el índice cuando existe, ajustar la letra y ver el progreso. |
| DOCX y HTML | Leer una representación del contenido. Comprueba tablas, imágenes y composición antes de reutilizarlo. |
| Markdown, TXT y LOG | Leer texto y ajustar el tamaño. Markdown interpreta encabezados, listas y otros elementos. |
| Imágenes | Abrir PNG, JPEG, GIF, WebP, BMP, SVG y AVIF. El análisis y la limpieza de AVIF aún no están disponibles. |

El botón del sol o la luna cambia el tema. El contenido de un PDF puede conservar los colores de su página original.

## Convertir formatos

Abre el documento y pulsa **Convertir formato**. Las opciones dependen del origen. En la captura se ve cómo convertir un PDF a Word, Markdown, texto, HTML o EPUB. Para una imagen se ofrece PDF.

![Selector de destinos para convertir un PDF](capturas/conversion.png)

**La conversión actualiza la entrada de la biblioteca.** Guarda el original fuera de la aplicación para poder recuperarlo. Convertir PDF a texto sirve para extraer párrafos. Puede perder columnas, notas, imágenes y estilos. Una foto de una página impresa requiere reconocimiento de texto (OCR), que FreeLector no realiza.

## Entender el análisis

En el lector pulsa el escudo **Peritaje y Privacidad** y después **Analizar PDF**. El proceso lee el documento local y presenta una vista de la página, hallazgos y una estructura interna desplegable.

En el ejemplo, busca el campo de autor en **Info / metadatos expuestos por pdf.js**. El dato *Ada Costa* está guardado en el archivo aunque no aparezca escrito en la página.

| Resultado | Cómo interpretarlo |
| --- | --- |
| Comprobado en el archivo (`direct`) | Se leyó un campo o se realizó una medición. El campo de autor, por ejemplo, puede contener un nombre inventado. |
| Indicio (`heuristic`) | Hay una señal que conviene revisar, como un texto muy pequeño. Amplía la zona antes de sacar conclusiones. |
| No se pudo comprobar (`unavailable`) | Falta evidencia. El dato podría seguir presente. |

**Exportar informe** guarda un archivo JSON con el análisis. Puede incluir nombres, campos, huellas y detalles del documento. Revísalo antes de compartirlo. Un hallazgo crítico puede bloquear la exportación de una copia.

## Limpiar y tapar

![Las cinco tareas de limpieza de PDF](capturas/limpieza.png)

| Tarea | Para qué sirve | Qué conviene revisar |
| --- | --- | --- |
| Quitar mis datos personales | Retira campos de información del PDF y metadatos XMP del catálogo. | Pueden quedar la fecha de modificación, imágenes con datos propios y texto identificativo. |
| Tapar datos concretos | Busca texto o permite definir una zona para cubrirla. | Verifica cada coincidencia y el área que queda tapada. |
| Limpieza a fondo | Reescribe la estructura interna del PDF. | Los datos que siguen en uso pueden conservarse. |
| Aplanar todo el PDF | Convierte las páginas en imágenes. | Se pierden texto seleccionable, accesibilidad y elementos interactivos. |
| Eliminar versiones anteriores | Reconstruye una sola revisión del PDF. | El contenido de la revisión actual sigue visible. |

### Guardar una copia

1. **Preparar** calcula la vista previa. Revisa las páginas y los avisos.
2. **Crear** genera el resultado en memoria. Si cambias de tarea o ajustas una opción, vuelve a preparar y crear la copia.
3. **Descargar copia** abre el diálogo de Windows. Usa un nombre nuevo. Si cancelas, puedes volver a intentarlo.
4. **Guardado** aparece dos segundos y deja visible la ruta elegida. Abre esa ruta y comprueba el archivo.

![Copia sin metadatos creada, con los botones Descargar copia y Deshacer](capturas/copia.png)

**Deshacer y volver al original** descarta la copia en memoria. El archivo que ya guardaste en disco permanece en su carpeta. Para aplicar dos operaciones seguidas, guarda la primera copia e impórtala como documento de entrada para la segunda.

### Ocultar un correo visible

Con la copia sin metadatos del [ejercicio inicial](../README.md#prueba-de-dos-minutos), vuelve a analizar y elige **Tapar datos concretos del texto**. Introduce `costa@example.org` en el campo de texto exacto. Prepara la vista previa censurada, revisa la zona negra y, si te convence, crea y descarga la copia.

![Resultado real del ejercicio con la línea de contacto cubierta en la esquina inferior izquierda](capturas/resultado.png)

En este ejemplo se tapa la línea completa porque el PDF agrupa el contacto en un mismo fragmento. El resultado se guarda como páginas de imagen. Comprueba visualmente la región. La búsqueda automática no detecta letras dentro de fotos ni coincidencias que cruzan páginas. Al volver a generar el documento pueden aparecer nuevos metadatos técnicos.

### Trabajar con otros formatos

En DOCX, EPUB, Markdown, texto, HTML e imágenes, abre el mismo escudo para ver las tareas disponibles. Por ejemplo, en DOCX puedes comprobar propiedades del documento y preparar una copia limpia. En texto puedes sustituir coincidencias. En una fotografía, limpiar metadatos no oculta personas, matrículas ni texto visible. Trabaja siempre con una copia y revisa el resultado en el visor de destino.

## Marcar y proteger

- **Marca de agua.** Elige una página y escribe un mensaje de hasta 60 caracteres, por ejemplo *Copia de lectura*. La vista previa muestra dónde se colocará. Una marca puede retirarse en ediciones posteriores.
- **Contraseña.** Crea una copia cifrada y configura los permisos de impresión, copia y modificación. Algunos lectores pueden ignorar estos permisos. Conserva la contraseña en un lugar seguro y prueba la copia en un lector que admita PDF cifrados.
- **Mensaje oculto.** Esta función experimental necesita una imagen compatible dentro del PDF. Con el campo vacío analiza la imagen. Solo crea una copia si introduces un mensaje. Un indicio estadístico requiere interpretación.

La reescritura puede afectar a las firmas existentes. Algunas herramientas se bloquean al encontrar campos de firma. Conserva siempre el documento firmado original.

## Comprobar y certificar

La **puntuación** ayuda a decidir qué revisar. Examina el desglose y los aspectos que no se pudieron medir antes de interpretar el número.

El **justificante JSON** recoge la huella SHA-256 del original y, si existe, la de la última copia indicada en pantalla. Comprueba el nombre de esa copia, prepara el justificante, créalo y descárgalo. Una huella permite comparar bytes. Por sí sola no acredita autoría, procedencia ni fecha. La firma opcional con una clave local requiere verificar por separado la identidad de su titular.

El **laboratorio** compara qué propiedades se mantienen tras distintas transformaciones. Admite PDF sencillos de una página, hasta 2 MiB y 262 144 píxeles de renderizado. Una página A4 puede superar ese límite. Si aparece «No se pudo comprobar», no interpretes ese resultado como una limpieza correcta.

## Verificar la descarga

En la [versión publicada](https://github.com/AnesMx96/FreeLector/releases/tag/v0.1.4) descarga `SHA256SUMS.txt`. En Windows abre PowerShell en la carpeta de descarga y ejecuta el comando del archivo que hayas elegido.

```powershell
Get-FileHash -Algorithm SHA256 .\FreeLector-0.1.4-Setup.exe
Get-FileHash -Algorithm SHA256 .\FreeLector-0.1.4.exe
```

Compara los 64 caracteres del resultado con la línea correspondiente. Si difieren, no ejecutes el archivo. Esta comprobación detecta diferencias con el archivo publicado. Los ejecutables de esta versión no tienen firma de editor.

## Si algo no sale como esperabas

| Situación | Qué hacer |
| --- | --- |
| No aparece Descargar copia | Comprueba si has pulsado Crear, si cambiaste de tarea o si hay un bloqueo. Las funciones de solo lectura generan resultados de análisis. |
| No encuentro el archivo | Revisa la ruta que figura bajo el botón después de guardar. Si solo preparaste la vista previa, todavía no hay un archivo en disco. |
| El lector no abre un PDF protegido | Trabaja con una versión sin cifrar obtenida de forma autorizada. |
| Un documento se ve diferente | Contrasta el original en su aplicación de origen. Conserva el archivo y describe el problema con un ejemplo ficticio en [Incidencias](https://github.com/AnesMx96/FreeLector/issues/new). |
