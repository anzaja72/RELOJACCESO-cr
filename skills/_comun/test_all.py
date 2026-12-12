#!/usr/bin/env python3
"""Pruebas de integridad y cálculo para las 9 skills de productividad BK."""
import json
import os
import subprocess
import tempfile
import unittest
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SKILLS = [
    ("bk-kpi-splh", "splh"),
    ("bk-kpi-tplh", "tplh"),
    ("bk-kpi-labor-pct", "labor"),
    ("bk-kpi-horas-ideales", "ideal"),
    ("bk-kpi-cobertura-franja", "franja"),
    ("bk-kpi-fuga-horas", "fuga"),
    ("bk-kpi-puente-variacion", "puente"),
    ("bk-kpi-punto-equilibrio", "equilibrio"),
    ("bk-kpi-costo-primo", "primo"),
]
RELOJ = os.path.join(ROOT, "_comun", "ejemplo", "reloj.json")
EXT = os.path.join(ROOT, "_comun", "ejemplo", "externos.json")


class TestSkillsBK(unittest.TestCase):
    def test_todas_las_skills_calculan_y_exportan(self):
        with tempfile.TemporaryDirectory() as tmp:
            for folder, kpi in SKILLS:
                script = os.path.join(ROOT, folder, "scripts", "bk_kpi.py")
                skill_md = os.path.join(ROOT, folder, "SKILL.md")
                self.assertTrue(os.path.isfile(script), f"Falta script en {folder}")
                self.assertTrue(os.path.isfile(skill_md), f"Falta SKILL.md en {folder}")

                # 1. Validación sin faltantes
                r_ok = subprocess.run(
                    ["python3", script, "faltantes", kpi, "--reloj", RELOJ, "--externos", EXT],
                    capture_output=True, text=True, check=False,
                )
                self.assertEqual(r_ok.returncode, 0, f"{folder} faltantes falló: {r_ok.stdout} {r_ok.stderr}")
                self.assertTrue(json.loads(r_ok.stdout)["listo"])

                # 2. Validación con externos vacío (debe pedir variables y devolver código 2)
                vacio = os.path.join(tmp, "vacio.json")
                with open(vacio, "w") as f:
                    f.write("{}")
                r_miss = subprocess.run(
                    ["python3", script, "faltantes", kpi, "--reloj", RELOJ, "--externos", vacio],
                    capture_output=True, text=True, check=False,
                )
                self.assertEqual(r_miss.returncode, 2, f"{folder} debió reportar faltantes")
                self.assertTrue(len(json.loads(r_miss.stdout)["faltan_del_usuario"]) >= 1)

                # 3. Ejecución JSON + CSV
                csv_out = os.path.join(tmp, f"{kpi}.csv")
                r_calc = subprocess.run(
                    ["python3", script, kpi, "--reloj", RELOJ, "--externos", EXT, "--json", "--csv", csv_out],
                    capture_output=True, text=True, check=True,
                )
                data = json.loads(r_calc.stdout)
                self.assertTrue(data["tiendas"], f"{folder} sin tiendas en resultado")
                self.assertFalse(data["tiendas"][0].get("error"), f"{folder} error: {data}")
                self.assertTrue(os.path.isfile(csv_out) and os.path.getsize(csv_out) > 10)

                if kpi == "puente":
                    self.assertTrue(data["tiendas"][0]["cuadra"])

    def test_paquetes_claude_y_chatgpt(self):
        # En el repositorio cada paquete va junto a su carpeta (skills/<skill>.skill). El manual sirve
        # el mismo archivo como .skill (Claude) y como .zip (ChatGPT): ver deploy/manual/nginx.conf.
        for folder, _ in SKILLS:
            for pkg in (os.path.join(ROOT, f"{folder}.skill"),):
                self.assertTrue(os.path.isfile(pkg), f"Falta paquete {pkg}")
                with zipfile.ZipFile(pkg) as zf:
                    names = set(zf.namelist())
                    self.assertIn(f"{folder}/SKILL.md", names)
                    self.assertIn(f"{folder}/scripts/bk_kpi.py", names)


if __name__ == "__main__":
    unittest.main(verbosity=2)
