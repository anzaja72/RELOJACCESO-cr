"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Eye, EyeOff } from "lucide-react";
import { useBrand } from "@/components/brand-theme";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api-client";
import { setSession } from "@/lib/client-session";
import type { SessionUser } from "@/lib/session";
import { APP } from "@/lib/config";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);
  const brand = useBrand();

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const res = await api.login({
        email,
        password,
        totp: totp || undefined,
      });
      setSession(res.token, res.user as SessionUser);
      const next = new URLSearchParams(window.location.search).get("next");
      // Solo rutas relativas del mismo origen: sin //, sin \ y sin caracteres de control.
      // Sin destino pedido, a Inicio: la bandeja de pendientes de su perfil.
      const safeNext = next && /^\/(?![\/\\])[^\\\u0000-\u001f]*$/.test(next) ? next : "/";
      router.push(safeNext);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo entrar");
    } finally {
      setBusy(false);
    }
  }

  // Pantalla dividida (diseño «Entrada Reloj CR», dic-2026): marca a la izquierda, formulario a la derecha.
  return (
    <main className="login-split">
      <section className="login-brand">
        <div className="login-logo" data-brand-mark>
          {brand?.logo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={brand.logo} alt={brand.name || "Logo"} />
          ) : (
            <span>{(brand?.name || APP.name).split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase()}</span>
          )}
          <div>
            <strong>{APP.name}</strong>
            <small>{brand?.name || "Control de asistencia"}</small>
          </div>
        </div>
        <div className="login-claim">
          <i aria-hidden="true" />
          <h1>Control de asistencia para toda la operación.</h1>
          <p>Portal administrativo para RR. HH., gerentes de zona, gerentes de tienda y coordinadores.</p>
        </div>
      </section>
      <section className="login-form">
        {/* Formulario real: Enter envía, como en cualquier inicio de sesión. */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <h2>Entrada {APP.name}</h2>
          <p className="muted">Ingresa tus credenciales administrativas para continuar.</p>
          <Label htmlFor="email">Correo</Label>
          <Input id="email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="nombre@empresa.co" />
          <Label htmlFor="password">Contraseña</Label>
          <div className="login-pass">
            <Input
              id="password"
              type={show ? "text" : "password"}
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Ingresa tu contraseña"
            />
            <button type="button" onClick={() => setShow((v) => !v)} aria-label={show ? "Ocultar contraseña" : "Mostrar contraseña"}>
              {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
          <Label htmlFor="totp">Código de verificación (solo si lo activó)</Label>
          <Input id="totp" inputMode="numeric" autoComplete="one-time-code" value={totp} onChange={(e) => setTotp(e.target.value)} placeholder="6 dígitos" />
          <Button type="submit" disabled={busy} className="login-submit">
            {busy ? "Entrando…" : "Entrar"}
          </Button>
          {error && <p className="err-text" role="alert">{error}</p>}
          <p className="muted login-alt">
            ¿Eres colaborador? Tus marcaciones están en <a href="/colaborador">Mis marcaciones</a>.
          </p>
        </form>
      </section>
    </main>
  );
}
