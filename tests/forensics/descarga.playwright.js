async page => {
  // Ejecutar con playwright-cli run-code --filename en un perfil de prueba
  // con un PDF convencional de una página abierto en el lector.
  const button = name => page.getByRole("button", { name, exact: typeof name === "string" });
  const click = name => button(name).click({ timeout: 15000 });
  const checkEmpty = async step => {
    if (await button(/^Descargar (copia|justificante)$/).count()) {
      throw new Error("Descarga anterior disponible al " + step);
    }
  };
  const create = async (prepare, apply, suffix) => {
    await click(prepare);
    await button(apply).waitFor({ timeout: 15000 });
    await checkEmpty("previsualizar " + suffix);
    await click(apply);
    const save = button("Descargar copia");
    await save.waitFor({ timeout: 15000 });
    const name = await page.locator(".operation-file-name").innerText();
    if (!(await save.isEnabled()) || !name.includes(suffix)) {
      throw new Error("Resultado inesperado: " + name);
    }
  };

  await click("Abrir Peritaje y Privacidad");
  await click("Analizar PDF");
  await button("Exportar informe").waitFor({ timeout: 15000 });
  await click(/^2 ·/);
  await checkEmpty("abrir la mesa");
  await create("Preparar copia sin metadatos", "Crear copia sin metadatos", "-sin-metadatos-");
  await click(/^3 ·/);
  await checkEmpty("cambiar de fase");
  await create("Ver dónde quedará la marca", "Crear copia con marca", "-marca-");
  await page.locator("#op-wm-text").fill("Otra marca");
  await checkEmpty("editar la marca");
  await create("Ver dónde quedará la marca", "Crear copia con marca", "-marca-");
  await page.locator('input[value$=".encrypt"]').locator("..").click();
  await checkEmpty("seleccionar contraseña");
  await page.locator("#op-user").fill("SoloPrueba-123!");
  await create("Preparar copia protegida", "Crear copia protegida", "-protegido-");
  await click("Preparar copia protegida");
  await button("Crear copia protegida").waitFor({ timeout: 15000 });
  await checkEmpty("repetir la vista previa");
  await click("Crear copia protegida");
  await click("Deshacer y volver al original");
  await checkEmpty("deshacer");
  await click(/^2 ·/);
  await create("Preparar copia sin metadatos", "Crear copia sin metadatos", "-sin-metadatos-");
  return "OK";
}
