# Nómina: cálculo de horas y archivo para Siesa

Responde al correo de nómina de Burger King del 4-dic-2026 («pendientes espacio 2 de diciembre»). Se usa en *Horas › Nómina de la quincena (Siesa)*, solo RR. HH. y superadmin.

## Reglas del cálculo

| Regla | Cómo lo hace Reloj |
| --- | --- |
| Redondeo de marcas | Cada marca (entrada, salida a descanso, regreso y salida) se redondea antes de calcular: minutos 0–19 → hora en punto; 20–49 → y media; 50–59 → hora siguiente. La marca original no cambia y sale en el detalle. |
| Jornada nocturna | De 19:00 a 6:00 (Ley 2466 de 2025). |
| Dominical y festivo | Por separado. Un festivo que cae en domingo cuenta como festivo. Cada hora va al día en que ocurre (un turno de domingo que pasa a un lunes festivo reparte sus horas). |
| Ordinarias y extras | Contra el turno aprobado en la malla: lo que pasa del turno (menos el almuerzo) es extra. **Sin malla aprobada todo cuenta como ordinario (con sus recargos) y no hay extras**; el día sale marcado «sin malla aprobada». |
| Descanso no marcado | Se descuenta el almuerzo del turno aprobado, de las horas con menos recargo (diurnas ordinarias primero), para no rebajar recargos por un descanso que no se marcó. Sin malla no se descuenta. |
| Salida a descanso sin regreso | Se asume que volvió tras el almuerzo programado (30 min si no hay); antes se perdía todo lo trabajado después. |
| Falta la salida | Con turno aprobado, se cierra en el fin del turno; sin turno, no se cuentan horas (antes se contaba hasta la medianoche). |
| Falta la entrada | No se cuentan horas; queda en Observaciones. |
| Turno que cruza medianoche | Cuenta en el día en que empezó, también después del descanso de madrugada. |

## Conceptos Siesa

| Categoría en Reloj | Concepto |
| --- | --- |
| Recargo nocturno ordinario | 005 |
| Recargo diurno dominical | 006 |
| Recargo nocturno dominical | 007 |
| Recargo diurno festivo | 008 |
| Recargo nocturno festivo | 009 |
| Extra diurna | 010 |
| Extra nocturna | 011 |
| Extra dominical o festiva (no tiene código, «na») | La extra (010 u 011) **más** el recargo dominical o festivo de esas horas (006–009) |
| Horas ordinarias diurnas | No van al archivo (las paga el sueldo) |

Novedades (opcional, casilla «Incluir novedades»): vacaciones 023, incapacidad 029, licencia remunerada 026, licencia no remunerada 501, accidente de trabajo 030, licencia de paternidad 031, de maternidad 032, día de cumpleaños 026, día de la familia 541, matrimonio 026, suspensión 500, ausencia sin justa causa 517, ausentismo 564. El valor va en días.

## Descargas

- **Archivo Siesa** (Excel o CSV con `;` y coma decimal): `Cedula`, `Valor` (horas), `Fecha` (fin de quincena, DD/MM/AAAA), `Concepto`, `Contrato` (de la ficha, campo «Contrato en Siesa»; vacío = 1). Una fila por persona, concepto y contrato. Quien no tiene cédula no va: el resumen lo avisa.
- **Cálculo detallado** (Excel): una fila por persona y día con turno aprobado, marcas originales y redondeadas, horas por concepto y observaciones, más un total por persona.
- API: `GET /api/v1/payroll-export?from=&to=&site=&format=json|siesa|siesa-csv|detalle|detalle-csv&novedades=1`.

## Por confirmar con nómina

1. **Minuto 20.** La regla dice «0–20 → en punto» y la tabla de ejemplos redondea 6:20 → 6:30. Reloj sigue la tabla. Cambiarlo es una constante (`ROUND_HALF_FROM_MIN` en `src/lib/payroll.ts`).
2. **Extras dominicales y festivas** sin código: ¿se envían como extra + recargo (como hoy) o con otro concepto?
3. **Porcentajes** del listado: festivo diurno 100 % pero dominical 90 %, y nocturno festivo 125 % (= nocturno dominical). Reloj no paga valores, solo envía horas; Siesa aplica sus porcentajes.
4. **Concepto 078** del archivo de ejemplo (horas sin otros recargos, con decimales que no son medias horas): ¿qué es? ¿Horas del personal de medio tiempo? Hoy Reloj no lo envía.
5. **Novedades en el archivo:** ¿van en días u horas, y en este mismo archivo?
6. **Descanso no marcado sin malla:** el sistema actual descuenta 30 min siempre; Reloj solo descuenta el almuerzo de la malla aprobada.
