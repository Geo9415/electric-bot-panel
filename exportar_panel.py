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


def _segundos_sin_luz(
    tramos: list[tuple[datetime, datetime | None]], inicio: datetime, fin: datetime
) -> float:
    """Segundos sin luz dentro de [inicio, fin] según los tramos CORTE→REST."""
    total = 0.0
    for desde, hasta in tramos:
        comienzo = max(desde, inicio)
        final = min(hasta or fin, fin)
        if final > comienzo:
            total += (final - comienzo).total_seconds()
    return total


def _serie_24h(
    tramos: list[tuple[datetime, datetime | None]], ahora: datetime
) -> list[int]:
    """Minutos sin luz en cada hora de las últimas 24 h (cronológico).

    Se reparte por diferencias de acumulados redondeados: la suma de los
    24 valores coincide exactamente con ``ultimas_24h.sin_luz_min``.
    """
    inicio_total = ahora - timedelta(hours=24)
    acumulado = [
        _segundos_sin_luz(tramos, inicio_total, inicio_total + timedelta(hours=h))
        for h in range(25)
    ]
    return [
        int(round(acumulado[h + 1] / 60)) - int(round(acumulado[h] / 60))
        for h in range(24)
    ]


def _dias_7(
    tramos: list[tuple[datetime, datetime | None]], ahora: datetime
) -> list[dict]:
    """7 buckets de 24 h hacia atrás (cronológico), sin/con luz por día.

    Mismo criterio que ``_ultimas_24h``: con tramos, con_luz = 1440 − sin_luz;
    sin ningún tramo no se inventa servicio (ambos a 0). Cada bucket se
    redondea por separado: el último coincide con ``ultimas_24h``.
    """
    inicio_total = ahora - timedelta(days=7)
    dias: list[dict] = []
    for d in range(7):
        inicio_d = inicio_total + timedelta(days=d)
        sin_min = int(round(
            _segundos_sin_luz(tramos, inicio_d, inicio_d + timedelta(days=1)) / 60
        ))
        dias.append(
            {
                "inicio": _iso(inicio_total + timedelta(days=d)),
                "sin_luz_min": sin_min,
                "con_luz_min": (1440 - sin_min) if tramos else 0,
            }
        )
    return dias


def _series_7d(
    eventos_por_circuito: list[list[tuple[datetime, str]]], ahora: datetime
) -> list[dict]:
    """Estado de todos los circuitos cada 30 min durante 7 días (336 puntos).

    El estado de un circuito en t es el de su último evento ≤ t (antes del
    primer evento: desconocido). Cada punto suma el nº de circuitos.
    """
    inicio = ahora - timedelta(days=7)
    # t_i = inicio + (i+1)·30 min, i=0..335: el último punto es ``ahora``.
    tiempos = [inicio + timedelta(minutes=30 * (i + 1)) for i in range(336)]
    indices = [0] * len(eventos_por_circuito)
    estados = ["desconocido"] * len(eventos_por_circuito)
    serie: list[dict] = []
    for t in tiempos:
        en_servicio = con_apagon = desconocido = 0
        for n, eventos in enumerate(eventos_por_circuito):
            idx = indices[n]
            while idx < len(eventos) and eventos[idx][0] <= t:
                estados[n] = (
                    "con_apagon" if eventos[idx][1] == "CORTE" else "en_servicio"
                )
                idx += 1
            indices[n] = idx
            if estados[n] == "en_servicio":
                en_servicio += 1
            elif estados[n] == "con_apagon":
                con_apagon += 1
            else:
                desconocido += 1
        serie.append(
            {
                "t": _iso(t),
                "en_servicio": en_servicio,
                "con_apagon": con_apagon,
                "desconocido": desconocido,
            }
        )
    return serie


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
              ahora: datetime,
              registro_eventos: list[tuple[datetime, str]] | None = None) -> dict:
    """Estado de un circuito desde la tabla eventos (o desconocido).

    Si se pasa ``registro_eventos`` se le añaden los (momento, tipo) del
    circuito en orden, para construir la ``series_7d`` global.
    """
    resultado: dict = {
        "clave": clave,
        "nombre": nombre,
        "estado": "desconocido",
        "desde": None,
        "duracion_min": None,
        "ultimas_24h": None,
        "ultimos_eventos": [],
        "cortes_24h": 0,
        "serie_24h": [0] * 24,
        "dias_7": _dias_7([], ahora),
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

    if registro_eventos is not None:
        registro_eventos.extend(
            (_parse_fecha(fila["momento_utc"]), fila["tipo"]) for fila in filas
        )
    resultado["ultimas_24h"] = _ultimas_24h(filas, ahora)
    tramos = _intervalos(filas)
    inicio_24h = ahora - timedelta(hours=24)
    resultado["cortes_24h"] = sum(
        1
        for fila in filas
        if fila["tipo"] == "CORTE"
        and inicio_24h <= _parse_fecha(fila["momento_utc"]) <= ahora
    )
    resultado["serie_24h"] = _serie_24h(tramos, ahora)
    resultado["dias_7"] = _dias_7(tramos, ahora)
    resultado["ultimos_eventos"] = [
        {
            "tipo": fila["tipo"],
            "momento": _iso(_parse_fecha(fila["momento_utc"])),
            "duracion_min": fila["duracion_min"],
            "origen": fila["origen"],
        }
        for fila in reversed(filas[-10:])
    ]
    return resultado


def generar(db_dir: Path, config_dir: Path, ahora: datetime) -> dict:
    """Construye el documento completo del panel."""
    canales: list[dict] = []
    eventos_por_circuito: list[list[tuple[datetime, str]]] = []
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
            circuitos = []
            for clave, nombre in canal["circuitos"]:
                registro: list[tuple[datetime, str]] = []
                circuitos.append(_circuito(con, clave, nombre, ahora, registro))
                eventos_por_circuito.append(registro)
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
        "series_7d": _series_7d(eventos_por_circuito, ahora),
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
