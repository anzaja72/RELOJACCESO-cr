# Perfiles de Reloj CR: qué ve y qué puede hacer cada uno

Cada usuario tiene un **perfil** (qué puede hacer) y un **alcance** (de qué sedes ve datos). Fuera de su alcance, una persona o una sede "no existe" para el usuario.

| Perfil | Alcance | En una frase |
|---|---|---|
| **Superadmin** | Todas las regiones y sedes | Administra todo: estructura, ajustes, marca y usuarios |
| **Gerente de zona** | Las sedes de su región | Opera y supervisa su región; no cambia la configuración |
| **Gerente de sede** | Solo su sede | Opera y supervisa su restaurante |
| **Operador de kiosco** | Solo su sede | Da de alta personas, activa tablets y atiende el kiosco; sin dinero ni auditoría |
| **Auditor** | Todas las sedes, solo lectura | Revisa y exporta; no modifica nada |

## Qué ve cada uno

| Dato o pantalla | Superadmin | Zona | Sede | Operador | Auditor |
|---|---|---|---|---|---|
| Personas y marcaciones | Todas | Su región | Su sede | Su sede | Todas |
| Reportes y panel del mes | Sí | Su región | Su sede | Su sede | Todas |
| Horas de cada trabajador | Sí | Sí | Sí | Sí | Sí |
| **Sueldos y valores en dinero** (solo RR. HH. y superadmin) | Sí | **No** | **No** | **No** | **No** |
| **Nómina**: consolidado de horas, conceptos y archivo Siesa, horas extra y recargos por persona (solo RR. HH. y superadmin; los demás no la ven ni en consulta, ni en el menú, ni en Reportes, ni en el Asistente IA) | Sí | **No** | **No** | **No** | **No** |
| Auditoría e integridad del registro | Todo | Su región | Su sede | **No** | Todo |
| IAnálisis | Sí | Su región | Su sede | Su sede | Todas |
| Ajustes | Sí, edita | Solo lectura | Solo lectura | Solo lectura | Solo lectura |
| Lista de usuarios | Sí | No | No | No | No |

## Qué puede hacer cada uno

| Acción | Superadmin | Zona | Sede | Operador | Auditor |
|---|---|---|---|---|---|
| Crear persona y capturar rostro | Sí | Sí | Sí | Sí | No |
| Activar un terminal (tablet) | Sí | Sí | Sí | Sí | No |
| Corregir una marca | Sí | Sí | Sí | No | No |
| Registrar una excepción (justificar una ausencia) | Sí | Sí | Sí | No | No |
| Fijar sueldo (también RR. HH.) | Sí | No | No | No | No |
| Asignar turnos | Sí | Sí | Sí | No | No |
| Exportar y descargar expediente PDF | Sí | Sí | Sí | No | Sí |
| Revocar una tablet | Sí | Sí | Sí | No | No |
| Crear o editar regiones y sedes | Sí | No | No | No | No |
| Cambiar ajustes, marca y logo | Sí | No | No | No | No |
| Crear o cambiar el catálogo de turnos | Sí | No | No | No | No |
| Enviar el informe mensual al sistema externo | Sí | No | No | No | No |

## Cosas que conviene saber

- **Cada perfil ve en el menú solo lo que usa, y solo eso puede abrir.** Si alguien escribe a mano la dirección de una pantalla que no está en su menú (por ejemplo el coordinador en Turnos o Auditoría, un gerente en Configuración, o cualquier perfil salvo superadmin y RR. HH. en Nómina), vuelve a Inicio sin ver errores. El menú es orientación: la API sigue aplicando los permisos de cada acción.
- **El auditor abre las fichas de Colaboradores en modo consulta** («Ver»): no le aparece Editar ni Guardar.
- **Un kiosco activado marca para quien esté frente a la tablet**, sin importar quién inició sesión en el navegador. El perfil solo importa para activarlo.
- **Un auditor nunca modifica datos**: no crea personas, no captura rostros, no corrige marcas ni cambia ajustes.
- **Cada acción sensible queda en la auditoría** con quién la hizo, sobre quién, en qué sede y cuándo.
- Todos los usuarios de prueba comparten la contraseña del servidor; en un piloto real cada persona debe tener la suya.

## Mis marcaciones (colaborador)

El colaborador no tiene usuario de la app. En `/colaborador` (dirección propia, fuera de la app, como el kiosco; `/mi` redirige allí), desde su celular, entra con su **número de documento** y un **PIN de 6 dígitos** que le genera RR. HH., el gerente de zona o su gerente en *Personas › Mis marcaciones* (se muestra una sola vez; generar otro anula el anterior). Ve solo lo suyo: la malla aprobada y sus cuatro marcas por día, de esta quincena o la anterior, con las horas netas. No marca, no corrige y no ve valores. Un colaborador retirado, inactivo o dado de baja ya no entra.

Corregir una marca o agregar una faltante es solo de **RR. HH. (nómina)** y superadmin, en *Operación*; queda el motivo y el valor anterior en auditoría.
