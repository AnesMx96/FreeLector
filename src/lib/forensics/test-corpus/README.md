# Corpus sintético de FreeLector

Las ocho muestras proceden de recetas cerradas de `attack-suite.ts`. El control dibuja un cuadrado negro sobre una página blanca de 32 × 32 puntos y lleva el título «Control FreeLector». Las variantes se crean en memoria, con un máximo de 4096 bytes por archivo. Cada llamada devuelve una copia. El generador solo admite seleccionar el directorio de salida o listar el inventario.

| Archivo | Bytes | Evidencia esperada |
|---|---:|---|
| control.pdf | 527 | Una página, sin XFA, JS ni objetos huérfanos. Referencia para la matriz. |
| xfa.pdf | 723 | El catálogo referencia AcroForm y este contiene un paquete XFA mínimo sin scripts. |
| js-openaction.pdf | 627 | OpenAction referencia una acción JavaScript cuyo contenido completo es un comentario. Se inspeccionan las claves del diccionario. |
| owner-vacio.pdf | 1391 | qpdf reconoce la contraseña vacía como contraseña de propietario. Instantánea fija del control cifrado con qpdf 12.2.0, AES-256 R6 y contraseña de usuario sintética. Se conservan sus bytes para evitar que la aleatoriedad del cifrado cambie el corpus. |
| pdf-zip.pdf | 549 | PDF válido con un ZIP vacío tras el último EOF. El directorio central vacío tiene desplazamiento absoluto y cero entradas. |
| huerfano.pdf | 602 | La xref incluye el objeto 6 0 R. El recorrido desde el trailer no lo alcanza. |
| compresion.pdf | 561 | Un stream Flate de 28 bytes se expande a 4096 espacios, en un solo nivel. El test impone el máximo al descompresor. |
| corrupto.pdf | 34 | Catálogo truncado, sin páginas, xref ni trailer. El parser rechaza el documento. |

## Reproducir

Desde la raíz, con Node 24.19.0 y las dependencias del proyecto ya instaladas:

```sh
node scripts/generate-forensics-fixtures.mjs --list
node scripts/generate-forensics-fixtures.mjs --out corpus-local
node --test --test-isolation=none "tests/forensics/*.test.mjs"
```

`--list` genera los bytes en memoria e imprime tamaño y SHA-256. `--out` crea un directorio nuevo y escribe los ocho PDF. Sin argumentos se crea un directorio temporal nuevo. Los nombres de archivo y su contenido son fijos. El hash del control es `9fd630349873640ea3dd7857b8c3e889772669b54c4bf01cc3bca1c05a3a2f5d`.

Las pruebas contrastan las señales con el Worker qpdf de FreeLector usando los WASM locales. Para la matriz comparan el título y el hash de dimensiones y píxeles RGB antes y después de cada operación. La fila de render utiliza la intención de impresión de MuPDF. El artefacto medido son sus píxeles, sin controlador físico de impresora. Las pruebas no abren un visor ni ejecutan acciones del documento.

La expansión fija solo caracteriza esta muestra. El catálogo no contiene PDFs con firma verificable, escaneos reales ni casos de descompresión anidada. El identificador de muestra se concede por igualdad de SHA-256, independientemente de lo que observe el parser.
