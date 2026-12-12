import { redirect } from "next/navigation";

/** Dirección anterior de Mis marcaciones: la entrada del colaborador ahora es /colaborador. */
export default function Mi() {
  redirect("/colaborador");
}
