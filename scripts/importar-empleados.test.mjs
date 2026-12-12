import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCsv, validateRows } from "./importar-empleados.mjs";

const types = new Map([
  ["gerente junior", { id: "et_gj", name: "Gerente Junior" }],
  ["amigo bk", { id: "et_bk", name: "AMIGO BK" }],
]);

test("parseCsv respeta comillas, BOM, saltos CRLF y filas vacías", () => {
  const rows = parseCsv('﻿codigo,cedula,nombre,cargo\r\nAP-01,"1.143.132.708","PÉREZ, JUAN ""EL""",Gerente Junior\r\n\r\n');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].nombre, 'PÉREZ, JUAN "EL"');
  assert.equal(rows[0].cedula, "1.143.132.708");
});

test("validateRows normaliza y acepta filas correctas", () => {
  const { rows, errors } = validateRows(parseCsv("codigo,cedula,nombre,cargo,tipo_jornada\nap-01,1.143.132.708,  ANA   LÓPEZ ,Gerente Junior,Gerente Junior"), types);
  assert.deepEqual(errors, []);
  assert.deepEqual(rows[0], { line: 2, codigo: "AP-01", cedula: "1143132708", nombre: "ANA LÓPEZ", cargo: "Gerente Junior", tipoId: "et_gj", tipoNombre: "Gerente Junior", ingreso: null, nacimiento: null, modalidad: null, ccosto: null, genero: null, celular: null, email: null, ciudad: null });
});

test("las fechas de ingreso y nacimiento aceptan AAAA-MM-DD y DD/MM/AAAA, y rechazan fechas imposibles", () => {
  const ok = validateRows(parseCsv("codigo,cedula,nombre,cargo,fecha_ingreso,fecha_nacimiento\nAP-01,1143132708,ANA LÓPEZ RÍOS,Gerente Junior,10/03/2025,1999-07-04"), types);
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.rows[0].ingreso, "2025-03-10");
  assert.equal(ok.rows[0].nacimiento, "1999-07-04");
  const bad = validateRows(parseCsv("codigo,cedula,nombre,cargo,fecha_ingreso\nAP-01,1143132708,ANA LÓPEZ RÍOS,Gerente Junior,30/02/2025"), types);
  assert.equal(bad.rows.length, 0);
  assert.match(bad.errors[0], /fecha_ingreso inválida/);
});

test("acepta los encabezados del maestro de empleados de nómina y sus datos de contacto", () => {
  const csv = [
    "codigo,Empleado,Nombre del empleado,Descripcion del cargo,modalidad,Descripcion C.O.,Descripcion ccosto,Fecha ingreso,Genero del empleado,Celular del contacto,Email del contacto,Ciudad de contacto,fecha de nacimiento",
    "AP-07,1143132708,ANA LÓPEZ RÍOS,Gerente Junior,Tiempo completo,ALTO PRADO,Restaurantes Caribe,10/03/2025,F,300 123 4567,Ana@Correo.com,Barranquilla,04/07/1999",
  ].join("\n");
  const { rows, errors } = validateRows(parseCsv(csv), types);
  assert.deepEqual(errors, []);
  assert.equal(rows[0].cedula, "1143132708");
  assert.equal(rows[0].nombre, "ANA LÓPEZ RÍOS");
  assert.equal(rows[0].tipoId, "et_gj");
  assert.equal(rows[0].ingreso, "2025-03-10");
  assert.equal(rows[0].nacimiento, "1999-07-04");
  assert.equal(rows[0].modalidad, "Tiempo completo");
  assert.equal(rows[0].ccosto, "Restaurantes Caribe");
  assert.equal(rows[0].genero, "Femenino");
  assert.equal(rows[0].celular, "300 123 4567");
  assert.equal(rows[0].email, "ana@correo.com");
  assert.equal(rows[0].ciudad, "Barranquilla");
  const bad = validateRows(parseCsv("codigo,cedula,nombre,cargo,genero,email,celular\nAP-08,1043667132,LUIS DÍAZ,AMIGO BK,X,luis@,12"), types);
  assert.match(bad.errors[0], /género inválido.*; email inválido; celular inválido/);
});

test("el tipo de jornada cae en el cargo si la columna falta", () => {
  const { rows, errors } = validateRows(parseCsv("codigo,cedula,nombre,cargo\nAP-02,1043667132,LUIS DÍAZ,AMIGO BK"), types);
  assert.deepEqual(errors, []);
  assert.equal(rows[0].tipoId, "et_bk");
});

test("validateRows reporta cada problema con su número de fila y no deja pasar filas malas", () => {
  const csv = [
    "codigo,cedula,nombre,cargo",
    "AP-01,123,ANA,Gerente Junior", // cédula corta
    "AP-02,1043667132,LUIS DÍAZ,Cargo Inventado", // tipo inexistente
    "AP-03,1043667133,MARÍA RÍOS,Gerente Junior",
    "AP-03,1043667134,OTRA PERSONA,Gerente Junior", // código repetido
    "AP-05,1043667133,TERCERA,Gerente Junior", // cédula repetida
    "A,1043667135,,Gerente Junior", // código y nombre inválidos
  ].join("\n");
  const { rows, errors } = validateRows(parseCsv(csv), types);
  assert.equal(rows.length, 1, "solo la fila 4 es válida");
  assert.equal(rows[0].codigo, "AP-03");
  assert.equal(errors.length, 5);
  assert.match(errors[0], /fila 2: .*cédula inválida/);
  assert.match(errors[1], /fila 3: .*no existe en Reloj/);
  assert.match(errors.join("\n"), /código repetido/);
  assert.match(errors.join("\n"), /cédula repetida/);
  assert.match(errors.at(-1), /fila 7: código inválido; nombre vacío/);
});

test("findSite: solo coincidencia exacta de id, código o nombre completo (nunca parcial)", async () => {
  const { findSite } = await import("./importar-empleados.mjs");
  const sites = [
    { id: "site_r03", code: "R03", name: "Café Central Chapinero" },
    { id: "site_r06", code: "R06", name: "Los Milagros" },
    { id: "site_ap", code: "AP", name: "Alto Prado" },
  ];
  assert.equal(findSite(sites, "AP").id, "site_ap");
  assert.equal(findSite(sites, "ap").id, "site_ap");
  assert.equal(findSite(sites, "site_r06").code, "R06");
  assert.equal(findSite(sites, "alto prado").code, "AP");
  assert.equal(findSite(sites, "CAFE CENTRAL CHAPINERO").code, "R03", "sin tildes ni mayúsculas, pero nombre completo");
  // El error real: «AP» no existía y coincidía por dentro con «Café Central CHAPinero».
  assert.equal(findSite(sites.filter((s) => s.code !== "AP"), "AP"), undefined);
  assert.equal(findSite(sites, "Alto"), undefined);
  assert.equal(findSite(sites, "Milagros"), undefined);
});
