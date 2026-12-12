/**
 * Nombre de cada tipo de novedad para pantallas (malla, Novedades, Mis marcaciones). Un tipo nuevo se agrega aquí:
 * si falta, la pantalla muestra el código crudo (p. ej. «dia_familia»).
 */
export const NOVELTY_LABEL: Record<string, string> = {
  vacaciones: "Vacaciones",
  incapacidad: "Incapacidad",
  capacitacion: "Capacitación",
  licencia: "Licencia remunerada",
  licencia_no_remunerada: "Licencia no remunerada",
  accidente_trabajo: "Accidente de trabajo",
  licencia_paternidad: "Licencia de paternidad",
  licencia_maternidad: "Licencia de maternidad",
  dia_cumpleanos: "Día de cumpleaños",
  dia_familia: "Día de la familia",
  matrimonio: "Matrimonio",
  suspension: "Suspensión",
  ausencia_injustificada: "Ausencia sin justa causa",
  ausentismo: "Ausentismo",
  retiro: "Renuncia / retiro",
  cambio_tienda: "Cambio temporal de tienda",
  otra: "Otra",
  marcacion_no_autorizada: "Marcación en tienda no autorizada",
  entrada_fuera_de_turno: "Nueva entrada fuera de turno",
  cobertura_urgente: "Cobertura urgente",
  otra_urgente: "Otra urgente",
  horas_adicionales: "Horas adicionales",
};

/** Nombre amigable de un tipo de novedad; si no está en la lista, el código con espacios y mayúscula inicial. */
export function noveltyLabel(type: string): string {
  if (NOVELTY_LABEL[type]) return NOVELTY_LABEL[type];
  const plain = type.replace(/_/g, " ");
  return plain.charAt(0).toUpperCase() + plain.slice(1);
}
