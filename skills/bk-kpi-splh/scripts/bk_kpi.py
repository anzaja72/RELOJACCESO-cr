#!/usr/bin/env python3
"""Calculadora de KPIs de productividad para tiendas Burger King con datos de Reloj CR.

Un solo archivo, sin dependencias (Python 3.9+). Lo usan todas las skills de productividad:
cada una llama a su subcomando.

    python3 bk_kpi.py faltantes <kpi> --externos externos.json   # qué hay que pedirle al usuario
    python3 bk_kpi.py <kpi> --reloj reloj.json --externos externos.json [--json] [--csv detalle.csv]

KPIs: splh, tplh, labor, ideal, franja, fuga, puente, equilibrio, primo

--reloj acepta, tal cual las devuelve el conector Reloj CR:
  * la respuesta de `horas_semanales` (con detalle_por_dia: true), una o una lista de semanas;
  * la respuesta de `horas_nomina` (horas por categoría legal del período);
  * o un objeto {"horas_semanales": [...], "horas_nomina": {...}} con ambas.

--externos son las variables que Reloj CR NO tiene (ventas, transacciones, costos, metas...).
Ver VARIABLES.md. Si falta algo obligatorio el script termina con código 2 y lista qué pedir.

Reglas: nunca inventa un dato. Las horas son NETAS (sin almuerzo) de las marcaciones del kiosco.
"""
from __future__ import annotations

import argparse
import csv
import json
import sys
from collections import defaultdict
from datetime import date as Date

# ───────────────────────── parámetros legales (Colombia) ─────────────────────────
# Factor de costo TOTAL por hora de cada categoría de `horas_nomina`, en múltiplos de la hora ordinaria.
# Igual que src/lib/payroll-co.ts: recargo nocturno 35 %, extra diurna 25 %, extra nocturna 75 %,
# dominical/festivo 80 % desde 2025-07-01, 90 % desde 2026-07-01 y 100 % desde 2027-07-01 (Ley 2466 de 2025).


def dominical_vigente(fecha: str) -> float:
    if fecha >= "2027-07-01":
        return 1.0
    if fecha >= "2026-07-01":
        return 0.9
    if fecha >= "2025-07-01":
        return 0.8
    return 0.75


def factores_categoria(fecha: str, override: dict | None = None) -> dict:
    dom = dominical_vigente(fecha)
    noc, exd, exn = 0.35, 0.25, 0.75
    f = {
        "ord_dia": 1.0,
        "ord_noche": 1 + noc,
        "ord_dom_dia": 1 + dom,
        "ord_dom_noche": 1 + noc + dom,
        "ord_fest_dia": 1 + dom,
        "ord_fest_noche": 1 + noc + dom,
        "ext_dia": 1 + exd,
        "ext_noche": 1 + exn,
        "ext_dom_dia": 1 + dom + exd,
        "ext_dom_noche": 1 + dom + exn,
        "ext_fest_dia": 1 + dom + exd,
        "ext_fest_noche": 1 + dom + exn,
    }
    if override:
        f.update({k: float(v) for k, v in override.items()})
    return f


TIPOS_RESPONSABLE = ("gerente", "coordinador", "subgerente", "jefe", "lider de turno", "líder de turno")

# ───────────────────────── utilidades ─────────────────────────


def hm_a_min(v) -> int | None:
    """'7:30' o '-1:05' → minutos. None si no es un H:MM."""
    if v is None or not isinstance(v, str) or ":" not in v:
        return None
    s = v.strip()
    neg = s.startswith("-")
    h, m = s.lstrip("-").split(":")[:2]
    try:
        t = int(h) * 60 + int(m)
    except ValueError:
        return None
    return -t if neg else t


def reloj_a_min(v) -> int | None:
    """'HH:MM' de reloj (00:00–23:59) → minuto del día."""
    t = hm_a_min(v)
    return t if t is not None and 0 <= t < 1440 else None


def r2(x):
    return None if x is None else round(x, 2)


def div(a, b):
    return None if a is None or not b else a / b


def dia_semana(fecha: str) -> str:
    return ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"][Date.fromisoformat(fecha).weekday()]


def norm(s) -> str:
    return str(s or "").strip().casefold()


def fmt_dinero(x, moneda="COP"):
    if x is None:
        return "—"
    return f"${x:,.0f}".replace(",", ".") + ("" if moneda == "COP" else f" {moneda}")


def fmt_pct(x):
    return "—" if x is None else f"{x * 100:.1f} %"


def fmt_n(x, dec=1):
    return "—" if x is None else f"{x:,.{dec}f}".replace(",", "X").replace(".", ",").replace("X", ".")


# ───────────────────────── lectura de Reloj CR ─────────────────────────


class Reloj:
    """Normaliza lo que devolvió el conector Reloj CR."""

    def __init__(self, data):
        self.semanas: list[dict] = []
        self.nomina: list[dict] = []
        self._absorber(data)

    def _absorber(self, d):
        if isinstance(d, list):
            for x in d:
                self._absorber(x)
        elif isinstance(d, dict):
            if "horas_semanales" in d or "horas_nomina" in d:
                self._absorber(d.get("horas_semanales") or [])
                self._absorber(d.get("horas_nomina") or [])
            elif "categorias" in d and "empleados" in d:
                self.nomina.append(d)
            elif "empleados" in d:
                self.semanas.append(d)
            elif "content" in d:  # respuesta MCP cruda: [{type:text, text:"{...}"}]
                for c in d["content"]:
                    if c.get("type") == "text":
                        self._absorber(json.loads(c["text"]))

    # --- filas por empleado-día ---
    def dias(self, incluir_responsables=True, tipos_responsable=TIPOS_RESPONSABLE):
        """Una fila por empleado y día con marcas, turno y neto."""
        out = []
        for s in self.semanas:
            for e in s.get("empleados", []):
                resp = es_responsable(e.get("tipo_jornada"), tipos_responsable)
                if resp and not incluir_responsables:
                    continue
                for d in e.get("dias") or []:
                    out.append(
                        {
                            "tienda": e.get("tienda") or "(sin tienda)",
                            "empleado": e.get("empleado"),
                            "empleado_id": e.get("empleado_id"),
                            "tipo_jornada": e.get("tipo_jornada"),
                            "responsable": resp,
                            **d,
                        }
                    )
        return out

    def tiene_detalle(self):
        return any(e.get("dias") for s in self.semanas for e in s.get("empleados", []))

    def tiendas(self):
        t = {e.get("tienda") for s in self.semanas for e in s.get("empleados", [])}
        t |= {e.get("tienda") for n in self.nomina for e in n.get("empleados", [])}
        return sorted(x for x in t if x)


def es_responsable(tipo, tipos=TIPOS_RESPONSABLE) -> bool:
    t = norm(tipo)
    return any(norm(x) in t for x in tipos)


def neto_min(d) -> int:
    """Minutos netos trabajados del día (de `neto`; si falta, de las marcas)."""
    n = hm_a_min(d.get("neto"))
    if n is not None:
        return max(n, 0)
    return sum(b - a for a, b in segmentos(d))


def segmentos(d):
    """Intervalos trabajados del día en minutos desde las 00:00 del día del turno (puede pasar de 1440)."""
    ent, sal = reloj_a_min(d.get("entrada")), reloj_a_min(d.get("salida"))
    if ent is None or sal is None:
        return []
    if sal <= ent:
        sal += 1440  # cruza medianoche: cuenta en el día en que empezó
    so, rg = reloj_a_min(d.get("sale_almuerzo")), reloj_a_min(d.get("regresa"))
    if so is not None and rg is not None:
        so = so + 1440 if so < ent else so
        rg = rg + 1440 if rg < ent else rg
        if ent <= so <= rg <= sal:
            return [(ent, so), (rg, sal)]
    return [(ent, sal)]


def turno_min(d):
    t = d.get("turno")
    if not t or "-" not in t:
        return None
    a, b = (reloj_a_min(x) for x in t.split("-", 1))
    if a is None or b is None:
        return None
    return a, (b + 1440 if b <= a else b)


def dif_reloj(a: int, b: int) -> int:
    """a − b en minutos de reloj, normalizado a (−720, 720]."""
    x = (a - b) % 1440
    return x - 1440 if x > 720 else x


# ───────────────────────── variables externas ─────────────────────────

PREGUNTAS = {
    "ventas_dia": "Ventas netas por día y tienda (sin IVA, sin propinas), del POS. Ej.: {\"2026-11-16\": 4850000}",
    "ventas_hora": "Ventas netas por hora (reporte horario del POS) por día y tienda. Ej.: {\"2026-11-16\": {\"12\": 900000}}",
    "transacciones_dia": "Número de transacciones/tickets por día y tienda (POS)",
    "costo_hora": "Costo de la hora ordinaria por tipo de jornada (salario ÷ horas del mes; con 42 h/sem ≈ salario ÷ 210), o uno promedio en 'default'",
    "factor_prestacional": "Factor prestacional/carga sobre la nómina (seguridad social, parafiscales, prestaciones). Ej.: 0.52 = 52 %",
    "meta_splh": "Meta de ventas por hora-hombre (SPLH) de la tienda",
    "meta_tplh": "Meta de transacciones por hora-hombre (TPLH)",
    "meta_labor_pct": "Meta de costo laboral como % de las ventas (presupuesto/AOP). Ej.: 0.14",
    "plan_ventas": "Ventas presupuestadas del período (plan/AOP)",
    "costo_hora_plan": "Costo por hora-hombre presupuestado (cargado) del período",
    "costo_insumos": "Costo de insumos/COGS del período (inventario inicial + compras − final) o food_cost_pct",
    "margen_variable_pct": "Costos variables sobre ventas distintos de la nómina: food cost %, regalías y fondo de publicidad %, empaques %, comisiones de domicilios %",
}

FALTANTES_KPI = {
    "splh": [["ventas_dia"]],
    "tplh": [["transacciones_dia"]],
    "labor": [["ventas_dia"], ["costo_hora", "costo_laboral"]],
    "ideal": [["ventas_dia"], ["meta_splh", "guia_despliegue"]],
    "franja": [["ventas_hora"], ["meta_splh", "guia_despliegue"]],
    "fuga": [["costo_hora"]],
    "puente": [["ventas_dia"], ["plan_ventas"], ["costo_hora", "costo_laboral"], ["costo_hora_plan"]],
    "equilibrio": [["costo_hora"], ["margen_variable_pct", "food_cost_pct"]],
    "primo": [["ventas_dia"], ["costo_hora", "costo_laboral"], ["costo_insumos", "food_cost_pct"]],
}

RELOJ_KPI = {
    "splh": "horas_semanales (detalle_por_dia: true)",
    "tplh": "horas_semanales (detalle_por_dia: true)",
    "labor": "horas_nomina del período (+ horas_semanales con detalle para el diario)",
    "ideal": "horas_semanales (detalle_por_dia: true)",
    "franja": "horas_semanales (detalle_por_dia: true)",
    "fuga": "horas_semanales (detalle_por_dia: true)",
    "puente": "horas_semanales (detalle_por_dia: true) de las semanas del período",
    "equilibrio": "horas_semanales (detalle_por_dia: true)",
    "primo": "horas_nomina del período (o horas_semanales con detalle)",
}


class Externos:
    def __init__(self, data: dict | None):
        self.d = data or {}
        self.moneda = self.d.get("moneda", "COP")

    def para(self, tienda: str | None) -> dict:
        """Variables globales + las de la tienda (si hay bloque `tiendas`)."""
        base = {k: v for k, v in self.d.items() if k != "tiendas"}
        tiendas = self.d.get("tiendas") or {}
        if tienda:
            t = norm(tienda)
            for nombre, vals in tiendas.items():
                n = norm(nombre)
                if n == t or n in t or t in n:
                    base.update(vals or {})
                    break
        return base

    def faltantes(self, kpi: str, tiendas: list[str]) -> list[str]:
        out = []
        for grupo in FALTANTES_KPI[kpi]:
            for t in tiendas or [None]:
                v = self.para(t)
                if not any(v.get(k) not in (None, {}, [], "") for k in grupo):
                    etiqueta = f" ({t})" if t and self.d.get("tiendas") else ""
                    out.append(f"{' o '.join(grupo)}{etiqueta}: {PREGUNTAS.get(grupo[0], '')}")
                    break
        return out


def costo_hora_de(v: dict, tipo_jornada: str | None) -> float | None:
    """Costo de la hora ORDINARIA (sin carga) para un tipo de jornada."""
    ch = v.get("costo_hora")
    if ch is None:
        return None
    if isinstance(ch, (int, float)):
        return float(ch)
    t = norm(tipo_jornada)
    for k, val in ch.items():
        if k != "default" and norm(k) and (norm(k) == t or norm(k) in t):
            return float(val)
    return float(ch["default"]) if "default" in ch else None


def carga(v: dict) -> float:
    return 1 + float(v.get("factor_prestacional") or 0)


def total_ventas(v: dict, fechas=None) -> float | None:
    vd = v.get("ventas_dia")
    if isinstance(vd, (int, float)):
        return float(vd)
    if not vd:
        return None
    return sum(float(x) for f, x in vd.items() if fechas is None or f in fechas)


# ───────────────────────── agregaciones base ─────────────────────────


def horas_por_tienda_dia(reloj: Reloj, ext: Externos):
    """{tienda: {fecha: {'h': horas netas, 'prog': programadas, 'inc': incidencias, 'pers': n}}}"""
    agg = defaultdict(lambda: defaultdict(lambda: {"h": 0.0, "prog": 0.0, "inc": 0, "pers": 0, "h_resp": 0.0, "prog_resp": 0.0}))
    for d in reloj.dias():
        v = ext.para(d["tienda"])
        if not v.get("incluir_responsables", True) and d["responsable"]:
            continue
        a = agg[d["tienda"]][d["fecha"]]
        n = neto_min(d) / 60
        p = hm_a_min(d.get("programado"))
        a["h"] += n
        a["prog"] += (p or 0) / 60
        if d["responsable"]:
            a["h_resp"] += n
            a["prog_resp"] += (p or 0) / 60
        a["inc"] += len(d.get("incidencias") or [])
        a["pers"] += 1 if n > 0 else 0
    return agg


def horas_por_tienda_hora(reloj: Reloj, ext: Externos):
    """{tienda: {fecha: {hora(0-23): horas-hombre}}}. Un turno que cruza medianoche queda en su fecha de inicio."""
    agg = defaultdict(lambda: defaultdict(lambda: defaultdict(float)))
    sin_marcas = 0
    for d in reloj.dias():
        v = ext.para(d["tienda"])
        if not v.get("incluir_responsables", True) and d["responsable"]:
            continue
        segs = segmentos(d)
        if not segs and neto_min(d) > 0:
            sin_marcas += 1
        for a, b in segs:
            m = a
            while m < b:
                fin = min(b, (m // 60 + 1) * 60)
                agg[d["tienda"]][d["fecha"]][(m // 60) % 24] += (fin - m) / 60
                m = fin
    return agg, sin_marcas


def costo_hora_promedio(reloj: Reloj, ext: Externos, tienda: str) -> float | None:
    """Costo cargado promedio ponderado por horas (sin recargos) de una tienda."""
    v = ext.para(tienda)
    num = den = 0.0
    for d in reloj.dias():
        if d["tienda"] != tienda:
            continue
        if not v.get("incluir_responsables", True) and d["responsable"]:
            continue
        c = costo_hora_de(v, d.get("tipo_jornada"))
        if c is None:
            continue
        h = neto_min(d) / 60
        num += h * c
        den += h
    if den == 0:
        c = costo_hora_de(v, None)
        return c * carga(v) if c is not None else None
    return num / den * carga(v)


def costo_desde_nomina(reloj: Reloj, ext: Externos):
    """{tienda: {...}} costo laboral cargado con recargos y extras, desde `horas_nomina`."""
    out = {}
    for n in reloj.nomina:
        hasta = (n.get("periodo") or {}).get("hasta") or "2026-12-31"
        for e in n.get("empleados", []):
            t = e.get("tienda") or "(sin tienda)"
            v = ext.para(t)
            if not v.get("incluir_responsables", True) and es_responsable(e.get("tipo_jornada")):
                continue
            fac = factores_categoria(hasta, v.get("factores_recargo"))
            base = costo_hora_de(v, e.get("tipo_jornada"))
            o = out.setdefault(t, {"horas": 0.0, "horas_extra": 0.0, "costo": 0.0, "costo_base": 0.0, "sin_costo": [], "periodo": n.get("periodo")})
            h_tot = float(e.get("horas_trabajadas") or 0)
            o["horas"] += h_tot
            for cat, h in (e.get("horas") or {}).items():
                if cat.startswith("ext"):
                    o["horas_extra"] += float(h)
            if base is None:
                o["sin_costo"].append(e.get("tipo_jornada"))
                continue
            k = carga(v)
            o["costo_base"] += h_tot * base * k
            o["costo"] += sum(float(h) * base * fac.get(cat, 1.0) for cat, h in (e.get("horas") or {}).items()) * k
    return out


# ───────────────────────── KPIs ─────────────────────────


def kpi_splh(reloj, ext):
    """Ventas por hora-hombre (SPLH) por tienda y día."""
    res = {"kpi": "SPLH · ventas por hora-hombre", "tiendas": []}
    for t, dias in sorted(horas_por_tienda_dia(reloj, ext).items()):
        v = ext.para(t)
        meta = v.get("meta_splh")
        filas = []
        for f in sorted(dias):
            a = dias[f]
            vta = (v.get("ventas_dia") or {}).get(f)
            filas.append({"fecha": f, "dia": dia_semana(f), "ventas": vta, "horas": r2(a["h"]), "personas": a["pers"], "splh": r2(div(vta, a["h"])), "incidencias": a["inc"], "vs_meta": r2(div(div(vta, a["h"]), meta) - 1) if meta and vta and a["h"] else None})
        con = [x for x in filas if x["ventas"] is not None and x["horas"]]
        vt, ht = sum(x["ventas"] for x in con), sum(x["horas"] for x in con)
        res["tiendas"].append({"tienda": t, "meta_splh": meta, "ventas": vt, "horas": r2(ht), "splh": r2(div(vt, ht)), "dias": filas, "dias_sin_ventas": [x["fecha"] for x in filas if x["ventas"] is None], "mejor": max(con, key=lambda x: x["splh"], default=None), "peor": min(con, key=lambda x: x["splh"], default=None)})
    return res


def kpi_tplh(reloj, ext):
    """Transacciones por hora-hombre y ticket promedio."""
    res = {"kpi": "TPLH · transacciones por hora-hombre", "tiendas": []}
    for t, dias in sorted(horas_por_tienda_dia(reloj, ext).items()):
        v = ext.para(t)
        filas = []
        for f in sorted(dias):
            h = dias[f]["h"]
            tx = (v.get("transacciones_dia") or {}).get(f)
            vta = (v.get("ventas_dia") or {}).get(f)
            filas.append({"fecha": f, "dia": dia_semana(f), "transacciones": tx, "horas": r2(h), "tplh": r2(div(tx, h)), "ticket": r2(div(vta, tx))})
        con = [x for x in filas if x["transacciones"] is not None and x["horas"]]
        tx, h = sum(x["transacciones"] for x in con), sum(x["horas"] for x in con)
        vt = sum((v.get("ventas_dia") or {}).get(x["fecha"]) or 0 for x in con)
        res["tiendas"].append({"tienda": t, "meta_tplh": v.get("meta_tplh"), "transacciones": tx, "horas": r2(h), "tplh": r2(div(tx, h)), "ticket_promedio": r2(div(vt, tx)) if vt else None, "dias": filas})
    return res


def kpi_labor(reloj, ext):
    """Costo laboral % sobre ventas (período, con recargos y extras si hay horas_nomina; diario estimado)."""
    res = {"kpi": "Labor % · costo laboral sobre ventas", "tiendas": []}
    nom = costo_desde_nomina(reloj, ext) if reloj.nomina else {}
    dias = horas_por_tienda_dia(reloj, ext)
    for t in sorted(set(nom) | set(dias)):
        v = ext.para(t)
        meta = v.get("meta_labor_pct")
        fechas = sorted(dias.get(t, {}))
        periodo = nom.get(t, {}).get("periodo")
        if periodo:
            vtas = total_ventas(v, {f for f in (v.get("ventas_dia") or {}) if periodo["desde"] <= f <= periodo["hasta"]}) if isinstance(v.get("ventas_dia"), dict) else total_ventas(v)
        else:
            vtas = total_ventas(v, set(fechas)) if isinstance(v.get("ventas_dia"), dict) else total_ventas(v)
        fuente, costo, horas, extra, base = None, None, None, None, None
        if v.get("costo_laboral") is not None:
            fuente, costo = "costo_laboral informado (nómina)", float(v["costo_laboral"])
        elif t in nom and nom[t]["costo"]:
            o = nom[t]
            fuente, costo, horas, extra, base = "horas_nomina × costo hora × recargos × carga", o["costo"], o["horas"], o["horas_extra"], o["costo_base"]
        chp = costo_hora_promedio(reloj, ext, t)
        if costo is None and chp is not None and t in dias:
            horas = sum(a["h"] for a in dias[t].values())
            fuente, costo = "horas netas × costo hora cargado (sin recargos: pida horas_nomina)", horas * chp
        if horas is None and t in dias:
            horas = sum(a["h"] for a in dias[t].values())
        diario = []
        for f in fechas:
            vta = (v.get("ventas_dia") or {}).get(f) if isinstance(v.get("ventas_dia"), dict) else None
            c = dias[t][f]["h"] * chp if chp else None
            diario.append({"fecha": f, "dia": dia_semana(f), "ventas": vta, "horas": r2(dias[t][f]["h"]), "costo_estimado": r2(c), "labor_pct": r2(div(c, vta))})
        pct = div(costo, vtas)
        res["tiendas"].append(
            {
                "tienda": t,
                "fuente_costo": fuente,
                "ventas": vtas,
                "horas": r2(horas),
                "costo_laboral": r2(costo),
                "labor_pct": r2(pct * 100) / 100 if pct is not None else None,
                "meta_labor_pct": meta,
                "desvio_pp": r2((pct - meta) * 100) if pct is not None and meta else None,
                "sobrecosto_vs_meta": r2(costo - meta * vtas) if pct is not None and meta else None,
                "horas_extra": r2(extra),
                "pct_horas_extra": r2(div(extra, horas)) if extra is not None else None,
                "costo_recargos_y_extras": r2(costo - base) if base else None,
                "costo_hora_cargado_prom": r2(chp),
                "tipos_sin_costo": sorted({x for x in nom.get(t, {}).get("sin_costo", []) if x}),
                "diario_estimado": diario,
            }
        )
    return res


def guia_personas(guia, ventas_hora):
    """Personas requeridas para unas ventas por hora según la guía [{ventas_hasta, personas}] (ordenada)."""
    for g in sorted(guia, key=lambda x: float(x["ventas_hasta"])):
        if ventas_hora <= float(g["ventas_hasta"]):
            return float(g["personas"])
    return float(sorted(guia, key=lambda x: float(x["ventas_hasta"]))[-1]["personas"])


def kpi_ideal(reloj, ext):
    """Horas reales vs. programadas vs. ideales según ventas."""
    res = {"kpi": "Horas reales vs. ideales", "tiendas": []}
    for t, dias in sorted(horas_por_tienda_dia(reloj, ext).items()):
        v = ext.para(t)
        chp = costo_hora_promedio(reloj, ext, t)
        filas = []
        for f in sorted(dias):
            a = dias[f]
            vta = (v.get("ventas_dia") or {}).get(f)
            ideal, metodo = None, None
            vh = (v.get("ventas_hora") or {}).get(f)
            if v.get("guia_despliegue") and vh:
                ideal, metodo = sum(guia_personas(v["guia_despliegue"], float(x)) for x in vh.values()), "guía por hora"
            elif v.get("meta_splh") and vta is not None:
                ideal, metodo = vta / float(v["meta_splh"]), "ventas ÷ meta SPLH"
            if ideal is not None and v.get("horas_fijas_dia"):
                ideal = max(ideal, float(v["horas_fijas_dia"]))
            exceso = a["h"] - ideal if ideal is not None else None
            filas.append({"fecha": f, "dia": dia_semana(f), "ventas": vta, "programadas": r2(a["prog"]), "reales": r2(a["h"]), "ideales": r2(ideal), "metodo": metodo, "real_vs_prog": r2(a["h"] - a["prog"]) if a["prog"] else None, "real_vs_ideal": r2(exceso), "costo_desvio": r2(exceso * chp) if exceso is not None and chp else None})
        con = [x for x in filas if x["ideales"] is not None]
        tot = lambda k: r2(sum(x[k] or 0 for x in con))
        exc = sum(x["real_vs_ideal"] for x in con)
        res["tiendas"].append({"tienda": t, "reales": tot("reales"), "programadas": tot("programadas"), "ideales": tot("ideales"), "real_vs_ideal": r2(exc), "costo_desvio": r2(exc * chp) if chp else None, "costo_hora_cargado_prom": r2(chp), "dias": filas, "dias_sin_ideal": [x["fecha"] for x in filas if x["ideales"] is None]})
    return res


def kpi_franja(reloj, ext):
    """Despliegue por franja horaria: horas-hombre en piso vs. requeridas por ventas de la hora."""
    res = {"kpi": "Cobertura por franja horaria", "tiendas": []}
    hh, sin_marcas = horas_por_tienda_hora(reloj, ext)
    res["dias_sin_marcas_completas"] = sin_marcas
    for t, dias in sorted(hh.items()):
        v = ext.para(t)
        vh_all = v.get("ventas_hora") or {}
        tol = float(v.get("tolerancia_personas", 0.5))
        celdas, patron = [], defaultdict(lambda: {"real": 0.0, "req": 0.0, "ventas": 0.0, "n": 0})
        for f in sorted(dias):
            vh = vh_all.get(f) or {}
            horas = set(dias[f]) | {int(h) for h in vh}
            for h in sorted(horas):
                real = dias[f].get(h, 0.0)
                vta = vh.get(str(h), vh.get(f"{h:02d}"))
                req = None
                if vta is not None:
                    vta = float(vta)
                    if v.get("guia_despliegue"):
                        req = guia_personas(v["guia_despliegue"], vta)
                    elif v.get("meta_splh"):
                        req = vta / float(v["meta_splh"])
                    if req is not None and v.get("minimo_personas"):
                        req = max(req, float(v["minimo_personas"]))
                gap = real - req if req is not None else None
                estado = None if gap is None else ("sobra" if gap > tol else "falta" if gap < -tol else "ok")
                celdas.append({"fecha": f, "dia": dia_semana(f), "hora": f"{h:02d}:00", "ventas": vta, "hh_reales": r2(real), "hh_requeridas": r2(req), "diferencia": r2(gap), "splh_hora": r2(div(vta, real)), "estado": estado})
                if req is not None:
                    p = patron[(dia_semana(f), h)]
                    p["real"] += real
                    p["req"] += req
                    p["ventas"] += vta
                    p["n"] += 1
        pat = [{"dia": d, "hora": f"{h:02d}:00", "hh_reales_prom": r2(p["real"] / p["n"]), "hh_requeridas_prom": r2(p["req"] / p["n"]), "diferencia_prom": r2((p["real"] - p["req"]) / p["n"]), "ventas_prom": r2(p["ventas"] / p["n"]), "semanas": p["n"]} for (d, h), p in patron.items()]
        orden = {d: i for i, d in enumerate(["lun", "mar", "mié", "jue", "vie", "sáb", "dom"])}
        pat.sort(key=lambda x: (orden[x["dia"]], x["hora"]))
        con = [c for c in celdas if c["diferencia"] is not None]
        res["tiendas"].append(
            {
                "tienda": t,
                "franjas_evaluadas": len(con),
                "hh_sobrantes": r2(sum(c["diferencia"] for c in con if c["diferencia"] > 0)),
                "hh_faltantes": r2(-sum(c["diferencia"] for c in con if c["diferencia"] < 0)),
                "pct_franjas_ok": r2(div(sum(1 for c in con if c["estado"] == "ok"), len(con))),
                "peores_sobra": sorted([c for c in con if c["estado"] == "sobra"], key=lambda c: -c["diferencia"])[:8],
                "peores_falta": sorted([c for c in con if c["estado"] == "falta"], key=lambda c: c["diferencia"])[:8],
                "patron_semanal": pat,
                "celdas": celdas,
            }
        )
    return res


def kpi_fuga(reloj, ext):
    """Fuga de horas por marcación: minutos pagados fuera del turno aprobado (llegar antes, salir después, trabajar sin turno)."""
    res = {"kpi": "Fuga de horas por marcación", "tiendas": []}
    por = defaultdict(lambda: {"antes": 0, "despues": 0, "sin_turno": 0, "almuerzo_extra": 0, "tarde": 0, "neto": 0, "casos": [], "personas": defaultdict(int)})
    for d in reloj.dias():
        v = ext.para(d["tienda"])
        tol = int(v.get("tolerancia_min", 5))
        p = por[d["tienda"]]
        n = neto_min(d)
        p["neto"] += n
        p["almuerzo_extra"] += int(d.get("almuerzo_excedido_min") or 0)
        p["tarde"] += int(d.get("llegada_tarde_min") or 0)
        tm = turno_min(d)
        if tm is None:
            if n > 0 and d.get("programado") != "descanso":
                p["sin_turno"] += n
                p["casos"].append({"fecha": d["fecha"], "empleado": d["empleado"], "tipo": "trabajó sin turno aprobado", "min": n})
                p["personas"][d["empleado"]] += n
            elif n > 0:
                p["sin_turno"] += n
                p["casos"].append({"fecha": d["fecha"], "empleado": d["empleado"], "tipo": "trabajó en su descanso", "min": n})
                p["personas"][d["empleado"]] += n
            continue
        ent, sal = reloj_a_min(d.get("entrada")), reloj_a_min(d.get("salida"))
        if ent is not None:
            antes = dif_reloj(tm[0], ent)
            if antes > tol:
                p["antes"] += antes
                p["casos"].append({"fecha": d["fecha"], "empleado": d["empleado"], "tipo": "entró antes del turno", "min": antes})
                p["personas"][d["empleado"]] += antes
        if sal is not None:
            despues = dif_reloj(sal, tm[1] % 1440)
            if despues > tol:
                p["despues"] += despues
                p["casos"].append({"fecha": d["fecha"], "empleado": d["empleado"], "tipo": "salió después del turno", "min": despues})
                p["personas"][d["empleado"]] += despues
    for t, p in sorted(por.items()):
        v = ext.para(t)
        chp = costo_hora_promedio(reloj, ext, t)
        fuga_h = (p["antes"] + p["despues"] + p["sin_turno"]) / 60
        res["tiendas"].append(
            {
                "tienda": t,
                "tolerancia_min": int(v.get("tolerancia_min", 5)),
                "horas_netas": r2(p["neto"] / 60),
                "horas_fuga": r2(fuga_h),
                "pct_fuga": r2(div(fuga_h, p["neto"] / 60)),
                "h_entrada_anticipada": r2(p["antes"] / 60),
                "h_salida_tardia": r2(p["despues"] / 60),
                "h_sin_turno": r2(p["sin_turno"] / 60),
                "costo_fuga": r2(fuga_h * chp) if chp else None,
                "costo_fuga_si_extra": r2(fuga_h * chp * 1.25) if chp else None,
                "h_almuerzo_excedido_fuera_de_piso": r2(p["almuerzo_extra"] / 60),
                "h_tardanzas": r2(p["tarde"] / 60),
                "top_personas": [{"empleado": k, "horas": r2(m / 60)} for k, m in sorted(p["personas"].items(), key=lambda x: -x[1])[:10]],
                "casos": sorted(p["casos"], key=lambda c: -c["min"])[:25],
            }
        )
    return res


def kpi_puente(reloj, ext):
    """Puente de variación del costo laboral y del Labor %: efecto ventas, efecto horas y efecto tarifa."""
    res = {"kpi": "Puente del costo laboral (ventas · horas · tarifa)", "tiendas": []}
    for t, dias in sorted(horas_por_tienda_dia(reloj, ext).items()):
        v = ext.para(t)
        fechas = set(dias)
        Va = total_ventas(v, fechas) if isinstance(v.get("ventas_dia"), dict) else total_ventas(v)
        Vp = float(v["plan_ventas"]) if v.get("plan_ventas") is not None else None
        Ha = sum(a["h"] for a in dias.values())
        Hp = float(v["plan_horas"]) if v.get("plan_horas") is not None else sum(a["prog"] for a in dias.values()) or None
        Hfijo = float(v["plan_horas_fijas"]) if v.get("plan_horas_fijas") is not None else sum(a["prog_resp"] for a in dias.values())
        rp = float(v["costo_hora_plan"]) if v.get("costo_hora_plan") is not None else None
        if v.get("costo_laboral") is not None and Ha:
            Ca = float(v["costo_laboral"])
            ra = Ca / Ha
        else:
            ra = costo_hora_promedio(reloj, ext, t)
            Ca = Ha * ra if ra else None
        if None in (Va, Vp, Hp, rp, ra) or not Va or not Vp:
            res["tiendas"].append({"tienda": t, "error": "faltan datos", "Va": Va, "Vp": Vp, "Hp": Hp, "rp": rp, "ra": ra})
            continue
        Hfijo = min(Hfijo, Hp)
        Hperm = Hfijo + (Hp - Hfijo) * Va / Vp  # horas permitidas a las ventas reales
        Cp = Hp * rp
        ef_v, ef_h, ef_r = (Hperm - Hp) * rp, (Ha - Hperm) * rp, (ra - rp) * Ha
        pp, pa = Cp / Vp, Ca / Va
        pv, ph = Hperm * rp / Va, Ha * rp / Va
        res["tiendas"].append(
            {
                "tienda": t,
                "plan": {"ventas": Vp, "horas": r2(Hp), "horas_fijas": r2(Hfijo), "costo_hora": r2(rp), "costo": r2(Cp), "labor_pct": r2(pp * 100) / 100},
                "real": {"ventas": Va, "horas": r2(Ha), "costo_hora": r2(ra), "costo": r2(Ca), "labor_pct": r2(pa * 100) / 100},
                "horas_permitidas_a_ventas_reales": r2(Hperm),
                "variacion_costo": r2(Ca - Cp),
                "efecto_ventas": r2(ef_v),
                "efecto_horas": r2(ef_h),
                "efecto_tarifa": r2(ef_r),
                "cuadra": abs(ef_v + ef_h + ef_r - (Ca - Cp)) < 1,
                "variacion_labor_pp": r2((pa - pp) * 100),
                "pp_por_ventas": r2((pv - pp) * 100),
                "pp_por_horas": r2((ph - pv) * 100),
                "pp_por_tarifa": r2((pa - ph) * 100),
                "historia": historia_puente(ef_v, ef_h, ef_r),
            }
        )
    return res


def historia_puente(ev, eh, er):
    efectos = {"ventas (volumen)": ev, "horas (eficiencia)": eh, "tarifa (costo por hora)": er}
    k, x = max(efectos.items(), key=lambda kv: abs(kv[1]))
    otros = sorted((abs(y) for kk, y in efectos.items() if kk != k), reverse=True)
    if otros and otros[0] and abs(x) < 1.5 * otros[0]:
        return "mixta: ningún efecto domina (≥1,5×); revise los dos mayores"
    return f"domina el efecto {k} ({'sube' if x > 0 else 'baja'} el costo)"


def kpi_equilibrio(reloj, ext):
    """Punto de equilibrio de la hora-hombre: ventas que paga una hora adicional y franjas donde no se paga."""
    res = {"kpi": "Equilibrio de la hora adicional (CVP)", "tiendas": []}
    hh, _ = horas_por_tienda_hora(reloj, ext)
    for t in sorted(hh):
        v = ext.para(t)
        chp = costo_hora_promedio(reloj, ext, t)
        var = v.get("margen_variable_pct")
        if var is None and v.get("food_cost_pct") is not None:
            var = float(v["food_cost_pct"]) + float(v.get("otros_variables_pct") or 0)
        mc = 1 - float(var) if var is not None else None
        if not chp or not mc or mc <= 0:
            res["tiendas"].append({"tienda": t, "error": "faltan costo_hora o costos variables", "costo_hora_cargado": r2(chp), "margen_contribucion": mc})
            continue
        be = chp / mc  # ventas incrementales que paga 1 hora-hombre
        meta = v.get("meta_labor_pct")
        splh_meta_costo = chp / float(meta) if meta else None
        franjas = []
        for f, horas in sorted(hh.get(t, {}).items()):
            vh = (v.get("ventas_hora") or {}).get(f) or {}
            for h, real in sorted(horas.items()):
                vta = vh.get(str(h), vh.get(f"{h:02d}"))
                if vta is None or real <= 0:
                    continue
                vta = float(vta)
                # ¿la última persona se paga? Supuesto conservador: quitarla no pierde ventas si con (real−1) se sostiene el SPLH meta.
                franjas.append({"fecha": f, "dia": dia_semana(f), "hora": f"{h:02d}:00", "ventas": vta, "hh": r2(real), "splh": r2(vta / real), "contribucion_por_hh": r2(vta * mc / real), "cubre_costo": vta * mc / real >= chp})
        fijos = v.get("costos_fijos_mes")
        res["tiendas"].append(
            {
                "tienda": t,
                "costo_hora_cargado": r2(chp),
                "margen_contribucion_pct": r2(mc),
                "ventas_equilibrio_por_hh": r2(be),
                "splh_para_meta_labor": r2(splh_meta_costo),
                "franjas_que_no_cubren": [x for x in franjas if not x["cubre_costo"]][:30],
                "pct_franjas_que_cubren": r2(div(sum(1 for x in franjas if x["cubre_costo"]), len(franjas))),
                "punto_equilibrio_mes": r2(float(fijos) / mc) if fijos else None,
            }
        )
    return res


def kpi_primo(reloj, ext):
    """Costo primo % = (insumos + costo laboral) / ventas; con y sin comisiones de domicilios."""
    lab = {x["tienda"]: x for x in kpi_labor(reloj, ext)["tiendas"]}
    res = {"kpi": "Costo primo %", "tiendas": []}
    for t, l in sorted(lab.items()):
        v = ext.para(t)
        vtas, costo_lab = l["ventas"], l["costo_laboral"]
        cogs = float(v["costo_insumos"]) if v.get("costo_insumos") is not None else (float(v["food_cost_pct"]) * vtas if v.get("food_cost_pct") is not None and vtas else None)
        dom = v.get("domicilios") or {}
        comision = None
        if dom.get("ventas") is not None and dom.get("comision_pct") is not None:
            comision = float(dom["ventas"]) * float(dom["comision_pct"])
        primo = (cogs or 0) + (costo_lab or 0) if cogs is not None and costo_lab is not None else None
        res["tiendas"].append(
            {
                "tienda": t,
                "ventas": vtas,
                "costo_insumos": r2(cogs),
                "food_cost_pct": r2(div(cogs, vtas)),
                "costo_laboral": costo_lab,
                "labor_pct": l["labor_pct"],
                "costo_primo": r2(primo),
                "costo_primo_pct": r2(div(primo, vtas)),
                "comision_domicilios": r2(comision),
                "costo_primo_pct_con_comisiones": r2(div((primo or 0) + comision, vtas)) if comision is not None and primo is not None else None,
                "meta_costo_primo_pct": v.get("meta_costo_primo_pct"),
                "fuente_costo_laboral": l["fuente_costo"],
            }
        )
    return res


KPIS = {"splh": kpi_splh, "tplh": kpi_tplh, "labor": kpi_labor, "ideal": kpi_ideal, "franja": kpi_franja, "fuga": kpi_fuga, "puente": kpi_puente, "equilibrio": kpi_equilibrio, "primo": kpi_primo}

# ───────────────────────── salida ─────────────────────────


def resumen_md(kpi, r, moneda="COP"):
    L = [f"## {r['kpi']}", ""]
    D = lambda x: fmt_dinero(x, moneda)
    for t in r["tiendas"]:
        L.append(f"### {t['tienda']}")
        if t.get("error"):
            L += [f"⚠️ {t['error']}: {json.dumps({k: v for k, v in t.items() if k not in ('tienda', 'error')}, ensure_ascii=False)}", ""]
            continue
        if kpi == "splh":
            L.append(f"SPLH {D(t['splh'])}/h · ventas {D(t['ventas'])} · {fmt_n(t['horas'])} h" + (f" · meta {D(t['meta_splh'])}" if t["meta_splh"] else ""))
            if t["mejor"]:
                L.append(f"Mejor día {t['mejor']['fecha']} ({t['mejor']['dia']}) {D(t['mejor']['splh'])} · peor {t['peor']['fecha']} ({t['peor']['dia']}) {D(t['peor']['splh'])}")
            if t["dias_sin_ventas"]:
                L.append(f"Sin ventas informadas: {', '.join(t['dias_sin_ventas'])}")
        elif kpi == "tplh":
            L.append(f"TPLH {fmt_n(t['tplh'])} tx/h · {t['transacciones']} tx · {fmt_n(t['horas'])} h · ticket {D(t['ticket_promedio'])}")
        elif kpi == "labor":
            L.append(f"Labor {fmt_pct(t['labor_pct'])} · costo {D(t['costo_laboral'])} · ventas {D(t['ventas'])}" + (f" · meta {fmt_pct(t['meta_labor_pct'])} ({t['desvio_pp']:+.1f} pp, {D(t['sobrecosto_vs_meta'])})" if t["desvio_pp"] is not None else ""))
            if t["horas_extra"] is not None:
                L.append(f"Horas extra {fmt_n(t['horas_extra'])} ({fmt_pct(t['pct_horas_extra'])}) · recargos y extras {D(t['costo_recargos_y_extras'])}")
            L.append(f"Fuente: {t['fuente_costo']}")
            if t["tipos_sin_costo"]:
                L.append(f"⚠️ Sin costo hora para: {', '.join(t['tipos_sin_costo'])}")
        elif kpi == "ideal":
            L.append(f"Reales {fmt_n(t['reales'])} h · programadas {fmt_n(t['programadas'])} h · ideales {fmt_n(t['ideales'])} h · desvío {fmt_n(t['real_vs_ideal'])} h ({D(t['costo_desvio'])})")
        elif kpi == "franja":
            L.append(f"Franjas OK {fmt_pct(t['pct_franjas_ok'])} de {t['franjas_evaluadas']} · sobran {fmt_n(t['hh_sobrantes'])} h-h · faltan {fmt_n(t['hh_faltantes'])} h-h")
            for c in t["peores_sobra"][:3]:
                L.append(f"  sobra {c['fecha']} {c['hora']}: {fmt_n(c['hh_reales'])} vs {fmt_n(c['hh_requeridas'])}")
            for c in t["peores_falta"][:3]:
                L.append(f"  falta {c['fecha']} {c['hora']}: {fmt_n(c['hh_reales'])} vs {fmt_n(c['hh_requeridas'])}")
        elif kpi == "fuga":
            L.append(f"Fuga {fmt_n(t['horas_fuga'])} h ({fmt_pct(t['pct_fuga'])}) · {D(t['costo_fuga'])} · antes {fmt_n(t['h_entrada_anticipada'])} h · después {fmt_n(t['h_salida_tardia'])} h · sin turno {fmt_n(t['h_sin_turno'])} h")
        elif kpi == "puente":
            L.append(f"Costo {D(t['plan']['costo'])} → {D(t['real']['costo'])} ({D(t['variacion_costo'])}) · Labor {fmt_pct(t['plan']['labor_pct'])} → {fmt_pct(t['real']['labor_pct'])}")
            L.append(f"Efecto ventas {D(t['efecto_ventas'])} ({t['pp_por_ventas']:+.1f} pp) · horas {D(t['efecto_horas'])} ({t['pp_por_horas']:+.1f} pp) · tarifa {D(t['efecto_tarifa'])} ({t['pp_por_tarifa']:+.1f} pp)")
            L.append(f"Lectura: {t['historia']}" + ("" if t["cuadra"] else " ⚠️ NO CUADRA: revise datos"))
        elif kpi == "equilibrio":
            L.append(f"Una hora-hombre cuesta {D(t['costo_hora_cargado'])} y se paga con {D(t['ventas_equilibrio_por_hh'])} de ventas (margen de contribución {fmt_pct(t['margen_contribucion_pct'])})")
            if t["splh_para_meta_labor"]:
                L.append(f"SPLH necesario para la meta de labor: {D(t['splh_para_meta_labor'])}")
            if t["pct_franjas_que_cubren"] is not None:
                L.append(f"Franjas donde la hora-hombre cubre su costo: {fmt_pct(t['pct_franjas_que_cubren'])}")
        elif kpi == "primo":
            L.append(f"Costo primo {fmt_pct(t['costo_primo_pct'])} = insumos {fmt_pct(t['food_cost_pct'])} + labor {fmt_pct(t['labor_pct'])}" + (f" · con comisiones {fmt_pct(t['costo_primo_pct_con_comisiones'])}" if t["costo_primo_pct_con_comisiones"] is not None else ""))
        L.append("")
    return "\n".join(L)


def filas_csv(kpi, r):
    clave = {"splh": "dias", "tplh": "dias", "labor": "diario_estimado", "ideal": "dias", "franja": "celdas", "fuga": "casos", "equilibrio": "franjas_que_no_cubren"}.get(kpi)
    for t in r["tiendas"]:
        if clave and t.get(clave):
            for f in t[clave]:
                yield {"tienda": t["tienda"], **f}
        else:
            yield {k: (json.dumps(v, ensure_ascii=False) if isinstance(v, (dict, list)) else v) for k, v in t.items() if k != clave}


def cargar(path):
    if not path:
        return None
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("kpi", choices=[*KPIS, "faltantes"])
    ap.add_argument("kpi_faltantes", nargs="?", help="con 'faltantes': el KPI a revisar")
    ap.add_argument("--reloj", help="JSON con lo que devolvió el conector Reloj CR")
    ap.add_argument("--externos", help="JSON con las variables que no están en Reloj CR")
    ap.add_argument("--json", action="store_true", help="salida JSON completa")
    ap.add_argument("--csv", help="escribe el detalle en este CSV")
    a = ap.parse_args(argv)

    ext = Externos(cargar(a.externos))
    if a.kpi == "faltantes":
        k = a.kpi_faltantes
        if k not in KPIS:
            ap.error(f"indique el KPI: {', '.join(KPIS)}")
        reloj = Reloj(cargar(a.reloj)) if a.reloj else None
        tiendas = reloj.tiendas() if reloj else list((ext.d.get("tiendas") or {}).keys())
        falt = ext.faltantes(k, tiendas)
        print(json.dumps({"kpi": k, "de_reloj_cr": RELOJ_KPI[k], "faltan_del_usuario": falt, "listo": not falt}, ensure_ascii=False, indent=2))
        return 2 if falt else 0

    if not a.reloj:
        ap.error("--reloj es obligatorio")
    reloj = Reloj(cargar(a.reloj))
    if not reloj.semanas and not reloj.nomina:
        print("No encontré datos de Reloj CR en --reloj (esperaba horas_semanales u horas_nomina).", file=sys.stderr)
        return 2
    if a.kpi not in ("labor", "primo") and not reloj.tiene_detalle():
        print("Este KPI necesita horas_semanales con detalle_por_dia: true.", file=sys.stderr)
        return 2
    falt = ext.faltantes(a.kpi, reloj.tiendas())
    if falt:
        print(json.dumps({"error": "faltan variables", "faltan_del_usuario": falt}, ensure_ascii=False, indent=2))
        return 2
    r = KPIS[a.kpi](reloj, ext)
    if a.csv:
        filas = list(filas_csv(a.kpi, r))
        campos = []
        for f in filas:
            campos += [k for k in f if k not in campos]
        with open(a.csv, "w", newline="", encoding="utf-8-sig") as fh:
            w = csv.DictWriter(fh, fieldnames=campos)
            w.writeheader()
            w.writerows(filas)
    print(json.dumps(r, ensure_ascii=False, indent=2, default=str) if a.json else resumen_md(a.kpi, r, ext.moneda))
    return 0


if __name__ == "__main__":
    sys.exit(main())
