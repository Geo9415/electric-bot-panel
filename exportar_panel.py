#!/usr/bin/env python3
"""Exporta el estado eléctrico a data.json para el panel (Telegram Web App).

Solo biblioteca estándar. Lee las bases de Electric_bot en modo solo
lectura (SQLite URI ``mode=ro``); nunca escribe en ellas ni importa
módulos del bot: el cálculo de intervalos se reimplementa aquí de forma
simple e independiente.

Uso:
    python3 exportar_panel.py [--db-dir DIR] [--config-dir DIR]
                              [--salida data.json] [--simular]

Por defecto ``db-dir`` es ``~/electric_bot/db`` y ``config-dir`` es
``~/electric_bot/config`` (para correr en el VPS). Cada canal tiene su
propia base ``canal_<clave>.db`` dentro de ``db-dir`` (la misma que
declara el campo ``db`` de ``config/<canal>.json``).

Contrato de salida: ver README.md.
"""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote

# Valores por defecto si no hay config/<canal>.json utilizable.
CANALES_DEFECTO: list[tuple[str, str, list[tuple[str, str]]]] = [
    ("habana", "Habana", [("A800", "Circuito A800")]),
    ("sierpe", "Sierpe", [("C50", "Circuito C50"), ("L1675", "Circuito L1675")]),
    ("une", "Une", [("MV", "Circuito MV")]),
]


def _parse_fecha(texto: str) -> datetime:
    """Parsea un momento_utc ISO8601 y lo normaliza a UTC."""
    momento = datetime.fromisoformat(texto)
    if momento.tzinfo is None:
        momento = momento.replace(tzinfo=timezone.utc)
    return momento.astimezone(timezone.utc)


def _iso(momento: datetime) -> str:
    return momento.astimezone(timezone.utc).isoformat()


def _conectar(ruta: Path) -> sqlite3.Connection:
    """Abre SQLite en solo lectura (URI mode=ro, sin crear el archivo)."""
    uri = "file:" + quote(str(ruta)) + "?mode=ro"
    con = sqlite3.connect(uri, uri=True)
    con.row_factory = sqlite3.Row
    return con


def _ruta_db(db_dir: Path, clave_canal: str, config: dict | None) -> Path | None:
    """Localiza la base de un canal dentro de db-dir.

    Orden: el campo ``db`` de la config (solo su nombre de archivo),
    ``canal_<clave>.db``, ``<clave>.db``. Devuelve None si no existe.
    """
    candidatos: list[Path] = []
    if config and isinstance(config.get("db"), str) and config["db"]:
        candidatos.append(db_dir / Path(config["db"]).name)
    candidatos.append(db_dir / f"canal_{clave_canal}.db")
    candidatos.append(db_dir / f"{clave_canal}.db")
    for ruta in candidatos:
        if ruta.is_file():
            return ruta
    return None


def _canales(config_dir: Path) -> list[dict]:
    """Lee config/*.json; si faltan, usa los valores por defecto.

    Devuelve una lista de dicts con clave, nombre, config (o None) y
    circuitos [(clave, nombre), ...] tomados de ``senales``.
    """
    encontrados: dict[str, dict] = {}
    if config_dir.is_dir():
        for ruta in sorted(config_dir.glob("*.json")):
            try:
                datos = json.loads(ruta.read_text(encoding="utf-8"))
            except (OSError, ValueError) as exc:
                print(f"aviso: no se pudo leer {ruta}: {exc}", file=sys.stderr)
                continue
            if not isinstance(datos, dict) or not isinstance(datos.get("clave"), str):
                continue
            clave = datos["clave"]
            nombre = datos.get("nombre") if isinstance(datos.get("nombre"), str) else clave
            circuitos: list[tuple[str, str]] = []
            senales = datos.get("senales")
            if isinstance(senales, list):
                for senal in senales:
                    if isinstance(senal, dict) and isinstance(senal.get("clave"), str):
                        nombre_s = senal.get("nombre")
                        if not (isinstance(nombre_s, str) and nombre_s):
                            nombre_s = f"Circuito {senal['clave']}"
                        circuitos.append((senal["clave"], nombre_s))
            encontrados[clave] = {
                "clave": clave,
                "nombre": nombre,
                "config": datos,
                "circuitos": circuitos,
            }
    if not encontrados:
        return [
            {
                "clave": clave,
                "nombre": nombre,
                "config": None,
                "circuitos": list(circuitos),
            }
            for clave, nombre, circuitos in CANALES_DEFECTO
        ]
    # Orden estable: los conocidos primero (habana, sierpe, une);
    # cualquier canal extra de config se añade después, por clave.
    orden = [clave for clave, _nombre, _circs in CANALES_DEFECTO]
    resultado = [encontrados[c] for c in orden if c in encontrados]
    resultado += [
        encontrados[c] for c in sorted(encontrados) if c not in orden
    ]
    # Si un canal conocido trae config pero sin senales, se le aplican
    # sus circuitos por defecto.
    defecto = {c: circs for c, _n, circs in CANALES_DEFECTO}
    for canal in resultado:
        if not canal["circuitos"] and canal["clave"] in defecto:
            canal["circuitos"] = list(defecto[canal["clave"]])
    return resultado


def _intervalos(filas: list[sqlite3.Row]) -> list[tuple[datetime, datetime | None]]:
    """Tramos CORTE→RESTABLECIMIENTO (mismo criterio que el bot).

    Un CORTE abre un tramo; el siguiente RESTABLECIMIENTO lo cierra.
    Si queda abierto, su fin es None (sigue en curso).
    """
    tramos: list[tuple[datetime, datetime | None]] = []
    abierto: datetime | None = None
    for fila in filas:
        momento = _parse_fecha(fila["momento_utc"])
        if fila["tipo"] == "CORTE" and abierto is None:
            abierto = momento
        elif fila["tipo"] == "RESTABLECIMIENTO" and abierto is not None:
            tramos.append((abierto, momento))
            abierto = None
    if abierto is not None:
        tramos.append((abierto, None))
    return tramos


def _ultimas_24h(filas: list[sqlite3.Row], ahora: datetime) -> dict | None:
    """Minutos con/sin luz en las últimas 24 h, solapando intervalos.

    None si no hay eventos, o si no hay ningún intervalo CORTE (el
    tiempo anterior al primer CORTE es desconocido: no se inventa).
    """
    if not filas:
        return None
    tramos = _intervalos(filas)
    if not tramos:
        return None
    inicio = ahora - timedelta(hours=24)
    sin_luz_seg = 0.0
    for desde, hasta in tramos:
        comienzo = max(desde, inicio)
        final = min(hasta or ahora, ahora)
        if final > comienzo:
            sin_luz_seg += (final - comienzo).total_seconds()
    sin_luz = int(round(sin_luz_seg / 60))
    return {"con_luz_min": 24 * 60 - sin_luz, "sin_luz_min": sin_luz}


def _circuito(con: sqlite3.Connection | None, clave: str, nombre: str,
              ahora: datetime) -> dict:
    """Estado de un circuito desde la tabla eventos (o desconocido)."""
    resultado: dict = {
        "clave": clave,
        "nombre": nombre,
        "estado": "desconocido",
        "desde": None,
        "duracion_min": None,
        "ultimas_24h": None,
        "ultimos_eventos": [],
    }
    if con is None:
        return resultado
    try:
        filas = con.execute(
            "SELECT tipo, momento_utc, duracion_min, origen FROM eventos "
            "WHERE circuito = ? ORDER BY momento_utc, id",
            (clave,),
        ).fetchall()
    except sqlite3.Error as exc:
        print(f"aviso: error leyendo eventos de {clave}: {exc}", file=sys.stderr)
        return resultado
    if not filas:
        return resultado

    ultimo = filas[-1]
    desde = _parse_fecha(ultimo["momento_utc"])
    if ultimo["tipo"] == "CORTE":
        estado = "sin_luz"
    elif ultimo["tipo"] == "RESTABLECIMIENTO":
        estado = "con_luz"
    else:
        estado = "desconocido"
    resultado["estado"] = estado
    resultado["desde"] = _iso(desde)
    if estado in ("sin_luz", "con_luz"):
        minutos = int((ahora - desde).total_seconds() // 60)
        resultado["duracion_min"] = max(0, minutos)

    resultado["ultimas_24h"] = _ultimas_24h(filas, ahora)
    resultado["ultimos_eventos"] = [
        {
            "tipo": fila["tipo"],
            "momento": _iso(_parse_fecha(fila["momento_utc"])),
            "duracion_min": fila["duracion_min"],
            "origen": fila["origen"],
        }
        for fila in reversed(filas[-5:])
    ]
    return resultado


def generar(db_dir: Path, config_dir: Path, ahora: datetime) -> dict:
    """Construye el documento completo del panel."""
    canales: list[dict] = []
    for canal in _canales(config_dir):
        ruta = _ruta_db(db_dir, canal["clave"], canal["config"])
        con: sqlite3.Connection | None = None
        if ruta is None:
            print(
                f"aviso: sin base para el canal {canal['clave']} en {db_dir}",
                file=sys.stderr,
            )
        else:
            try:
                con = _conectar(ruta)
            except sqlite3.Error as exc:
                print(f"aviso: no se pudo abrir {ruta}: {exc}", file=sys.stderr)
        try:
            circuitos = [
                _circuito(con, clave, nombre, ahora)
                for clave, nombre in canal["circuitos"]
            ]
        finally:
            if con is not None:
                con.close()
        canales.append(
            {"clave": canal["clave"], "nombre": canal["nombre"], "circuitos": circuitos}
        )
    return {
        "generado_en": _iso(ahora),
        "fuente": "Electric_bot · VPS",
        "canales": canales,
    }


def escribir_atomico(ruta: Path, texto: str) -> None:
    """Escribe vía temporal en el mismo directorio + os.replace."""
    ruta = ruta.expanduser()
    directorio = ruta.parent
    directorio.mkdir(parents=True, exist_ok=True)
    fd, temporal = tempfile.mkstemp(
        dir=str(directorio), prefix=ruta.name + ".", suffix=".tmp"
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(texto)
            fh.flush()
            os.fsync(fh.fileno())
        # mkstemp crea con 0600; el panel debe ser legible por el
        # servidor web / git en el clon del VPS.
        os.chmod(temporal, 0o644)
        os.replace(temporal, ruta)
    except BaseException:
        try:
            os.unlink(temporal)
        except OSError:
            pass
        raise


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Exporta el estado eléctrico (data.json) del bot al panel."
    )
    parser.add_argument(
        "--db-dir",
        default="~/electric_bot/db",
        help="Directorio con canal_<canal>.db (defecto: %(default)s)",
    )
    parser.add_argument(
        "--config-dir",
        default="~/electric_bot/config",
        help="Directorio con <canal>.json (defecto: %(default)s)",
    )
    parser.add_argument(
        "--salida",
        default="data.json",
        help="Archivo de salida (defecto: %(default)s)",
    )
    parser.add_argument(
        "--simular",
        action="store_true",
        help="Imprime el JSON por stdout sin escribir ningún archivo",
    )
    args = parser.parse_args(argv)

    ahora = datetime.now(timezone.utc)
    documento = generar(
        Path(args.db_dir).expanduser(),
        Path(args.config_dir).expanduser(),
        ahora,
    )
    texto = json.dumps(documento, ensure_ascii=False, indent=2) + "\n"
    if args.simular:
        sys.stdout.write(texto)
        return 0
    escribir_atomico(Path(args.salida), texto)
    total = sum(len(c["circuitos"]) for c in documento["canales"])
    print(
        f"data.json escrito: {len(documento['canales'])} canal(es), "
        f"{total} circuito(s), generado_en={documento['generado_en']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
