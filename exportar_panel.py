#!/usr/bin/env python3
"""Exporta el estado eléctrico a data.json para el panel (Telegram Web App).

Solo biblioteca estándar. Lee las bases de Electric_bot en modo solo
lectura (SQLite URI ``mode=ro``); nunca escribe en ellas ni importa
módulos del bot: el cálculo de intervalos se reimplementa aquí de forma
simple e independiente.

Uso:
    python3 exportar_panel.py [--db-dir DIR] [--config-dir DIR]
                              [--bot-db RUTA] [--salida data.json]
                              [--simular]

Por defecto ``db-dir`` es ``~/electric_bot/db`` y ``config-dir`` es
``~/electric_bot/config`` (para correr en el VPS). Cada canal tiene su
propia base ``canal_<clave>.db`` dentro de ``db-dir`` (la misma que
declara el campo ``db`` de ``config/<canal>.json``).

Contrato de salida: ver README.md.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sqlite3
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote

# Hora local de Cuba: UTC−4 fijo (misma convención que el bot).
_TZ_CUBA = timezone(timedelta(hours=-4))

# Valores por defecto si no hay config/<canal>.json utilizable.
CANALES_DEFECTO: list[tuple[str, str, list[tuple[str, str]]]] = [
    ("habana", "Habana", [("A800", "Circuito A800")]),
    ("sierpe", "Sierpe", [("C50", "Circuito C50")]),
    ("une", "Une", [("MV", "Circuito MV")]),
]

# Nombre visible uniforme por clave de circuito (decisión del dueño):
# es el texto que el panel muestra como título en tarjetas, navegación,
# mapa, carriles/leyenda y detalle. C50 es hoy la única señal de Sierpe
# (sin fusión en la config actual). Toda clave fuera de este mapa
# conserva tal cual el nombre que trae su config (campo ``nombre``).
NOMBRES_VISIBLE: dict[str, str] = {
    "A800": "A800-La Habana",
    "C50": "La Sierpe-Sancti Spíritus",
    "P314+P319": "P314 + P319",
    "MV": "Montes Verdes-Granma",
}


def _nombre_visible(clave: str, nombre: str) -> str:
    """Nombre visible del panel para un circuito: mapa o nombre de config."""
    return NOMBRES_VISIBLE.get(clave, nombre)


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
            # Vigilancias combinadas (p. ej. P314+P319): cada una se
            # exporta como un circuito propio; sus eventos viven en la
            # tabla eventos bajo la clave de la vigilancia.
            vigilancias: list[tuple[str, str]] = []
            lista_vig = datos.get("vigilancias")
            if isinstance(lista_vig, list):
                for vig in lista_vig:
                    if not isinstance(vig, dict):
                        continue
                    clave_v = vig.get("clave")
                    if not (isinstance(clave_v, str) and clave_v.strip()):
                        continue
                    clave_v = clave_v.strip()
                    nombre_v = vig.get("nombre")
                    if not (isinstance(nombre_v, str) and nombre_v.strip()):
                        nombre_v = clave_v
                    vigilancias.append((clave_v, nombre_v.strip()))
            # Fusión de señales: solo si la config pide unificar y da
            # nombre unificado. Sin ambos, el canal se exporta señal a
            # señal como hasta ahora.
            nombre_unificado = datos.get("nombre_unificado")
            unificar = (
                datos.get("unificar") is True
                and isinstance(nombre_unificado, str)
                and bool(nombre_unificado.strip())
                and bool(circuitos)
            )
            encontrados[clave] = {
                "clave": clave,
                "nombre": nombre,
                "config": datos,
                "circuitos": circuitos,
                "vigilancias": vigilancias,
                "unificar": unificar,
                "nombre_unificado": nombre_unificado.strip() if unificar else None,
            }
    if not encontrados:
        return [
            {
                "clave": clave,
                "nombre": nombre,
                "config": None,
                "circuitos": list(circuitos),
                "vigilancias": [],
                "unificar": False,
                "nombre_unificado": None,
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
        # Si los circuitos por defecto acaban de rellenar la lista, la
        # fusión pedida por la config se evalúa con la lista ya completa.
        config = canal.get("config") or {}
        nombre_unificado = config.get("nombre_unificado")
        canal["unificar"] = (
            config.get("unificar") is True
            and isinstance(nombre_unificado, str)
            and bool(nombre_unificado.strip())
            and bool(canal["circuitos"])
        )
        canal["nombre_unificado"] = (
            nombre_unificado.strip() if canal["unificar"] else None
        )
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


def _promedio_apagon_min(
    tramos: list[tuple[datetime, datetime | None]],
    inicio_ventana: datetime,
    ahora: datetime,
) -> int | None:
    """Media (entera) de la duración de los intervalos cerrados que
    terminan dentro de [inicio_ventana, ahora]; None si no hay ninguno.

    La duración es la del intervalo completo (hasta − desde), aunque el
    intervalo haya empezado antes de la ventana.
    """
    duraciones = [
        (hasta - desde).total_seconds() / 60
        for desde, hasta in tramos
        if hasta is not None and inicio_ventana <= hasta <= ahora
    ]
    if not duraciones:
        return None
    return int(round(sum(duraciones) / len(duraciones)))


def _calendario_28d(
    tramos: list[tuple[datetime, datetime | None]],
    primer_evento: datetime | None,
    ahora: datetime,
) -> list[list[int | None]]:
    """Calendario 7×6 (% sin luz) de las últimas 4 semanas (28 días).

    Filas Lun..Dom y columnas bloques 00–04…20–24, todo en hora Cuba
    (UTC−4 fijo). Ventana deslizante [ahora−28 d, ahora]. Cada celda
    agrega las 4 ocurrencias de ese día/bloque dentro de la ventana:
    denominador = tiempo observado de la celda (desde el primer evento
    del circuito; el tiempo anterior no cuenta ni como con ni sin luz,
    y ningún tramo posterior a ``ahora`` cuenta), numerador = solape
    con los intervalos de corte. Sin primer evento o con denominador 0
    en la celda → None. Redondeo a entero, acotado a 0–100.
    """
    matriz: list[list[int | None]] = [[None] * 6 for _ in range(7)]
    if primer_evento is None:
        return matriz
    inicio_ventana = ahora - timedelta(days=28)
    obs_inicio = max(inicio_ventana, primer_evento)
    if obs_inicio >= ahora:
        return matriz
    numeradores = [[0.0] * 6 for _ in range(7)]
    denominadores = [[0.0] * 6 for _ in range(7)]
    fecha_cuba = inicio_ventana.astimezone(_TZ_CUBA).date()
    ultima_fecha = ahora.astimezone(_TZ_CUBA).date()
    while fecha_cuba <= ultima_fecha:
        fila = fecha_cuba.weekday()  # Lun=0 … Dom=6, en fecha Cuba
        for bloque in range(6):
            ini_celda = datetime(
                fecha_cuba.year, fecha_cuba.month, fecha_cuba.day,
                bloque * 4, tzinfo=_TZ_CUBA,
            )
            fin_celda = ini_celda + timedelta(hours=4)
            ini_obs = max(ini_celda, obs_inicio)
            fin_obs = min(fin_celda, ahora)
            if fin_obs <= ini_obs:
                continue
            denominadores[fila][bloque] += (fin_obs - ini_obs).total_seconds()
            for desde, hasta in tramos:
                comienzo = max(desde, ini_obs)
                final = min(hasta if hasta is not None else fin_obs, fin_obs)
                if final > comienzo:
                    numeradores[fila][bloque] += (
                        final - comienzo
                    ).total_seconds()
        fecha_cuba += timedelta(days=1)
    for f in range(7):
        for b in range(6):
            den = denominadores[f][b]
            if den > 0:
                pct = int(round(100.0 * numeradores[f][b] / den))
                matriz[f][b] = max(0, min(100, pct))
    return matriz


def _tiempos_7d(ahora: datetime) -> list[datetime]:
    """336 instantes cada 30 min en 7 días; el último es ``ahora``.

    Es la misma ventana de la serie global y de la serie por circuito,
    para que ambas sean comparables punto a punto.
    """
    inicio = ahora - timedelta(days=7)
    return [inicio + timedelta(minutes=30 * (i + 1)) for i in range(336)]


def _serie_7d_circuito(
    eventos: list[tuple[datetime, str]], ahora: datetime
) -> list[dict]:
    """Estado de UN circuito cada 30 min durante 7 días (336 puntos).

    ``eventos`` va ordenado por momento, con tipos CORTE /
    RESTABLECIMIENTO (sintéticos de último-evento en el caso fusionado). El
    estado en t es el del último evento ≤ t; antes del primero,
    ``desconocido``.
    """
    serie: list[dict] = []
    idx = 0
    estado = "desconocido"
    for t in _tiempos_7d(ahora):
        while idx < len(eventos) and eventos[idx][0] <= t:
            estado = "sin_luz" if eventos[idx][1] == "CORTE" else "con_luz"
            idx += 1
        serie.append({"t": _iso(t), "estado": estado})
    return serie


def _series_7d(
    eventos_por_circuito: list[list[tuple[datetime, str]]], ahora: datetime
) -> list[dict]:
    """Estado de todos los circuitos cada 30 min durante 7 días (336 puntos).

    El estado de un circuito en t es el de su último evento ≤ t (antes del
    primer evento: desconocido). Cada punto suma el nº de circuitos.
    """
    tiempos = _tiempos_7d(ahora)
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


def _intervalos_ultimo_evento(
    flujos: list[list[tuple[datetime, int, str]]],
) -> tuple[
    list[tuple[datetime, datetime | None]],
    list[tuple[datetime, str]],
    str,
    datetime | None,
]:
    """Fusiona varios flujos en uno solo de último-evento-manda.

    Las señales unificadas son el mismo circuito físico, así que manda
    el evento más reciente entre todas (la misma regla que el bot:
    «el evento más reciente entre ambas señales»). Todos los eventos
    se ordenan por (momento_utc, id) y el estado en cada instante es
    el tipo del último evento: CORTE → sin_luz, RESTABLECIMIENTO →
    con_luz; antes del primero, desconocido. Un RESTABLECIMIENTO de
    una señal cierra un corte abierto por otra y viceversa; un CORTE
    viejo sin restablecimiento registrado en su señal no deja el
    circuito «sin luz» para siempre si la otra señal siguió
    restableciendo (hueco conocido del clasificador de averías, S3).

    Devuelve (tramos, eventos sintéticos CORTE/RESTABLECIMIENTO solo
    en los cambios de estado del flujo fusionado, estado actual,
    desde = instante en que el flujo entró en su estado actual).
    """
    mezclados = sorted(
        (momento, id_evento, tipo)
        for flujo in flujos
        for momento, id_evento, tipo in flujo
    )
    tramos: list[tuple[datetime, datetime | None]] = []
    sinteticos: list[tuple[datetime, str]] = []
    categoria = "desconocido"
    desde_cat: datetime | None = None
    abierto: datetime | None = None
    for momento, _id_evento, tipo in mezclados:
        if tipo == "CORTE":
            nueva = "sin_luz"
        elif tipo == "RESTABLECIMIENTO":
            nueva = "con_luz"
        else:
            continue
        if nueva == categoria:
            continue
        if nueva == "sin_luz":
            abierto = momento
            sinteticos.append((momento, "CORTE"))
        else:
            if categoria == "sin_luz" and abierto is not None:
                tramos.append((abierto, momento))
            abierto = None
            sinteticos.append((momento, "RESTABLECIMIENTO"))
        categoria = nueva
        desde_cat = momento
    if abierto is not None:
        tramos.append((abierto, None))
    return tramos, sinteticos, categoria, desde_cat


def _ultimas_24h_tramos(
    tramos: list[tuple[datetime, datetime | None]], ahora: datetime
) -> dict | None:
    """Minutos con/sin luz en las últimas 24 h según unos tramos.

    None si no hay ningún tramo (el tiempo anterior al primer CORTE
    es desconocido: no se inventa).
    """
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


def _ultimas_24h(filas: list[sqlite3.Row], ahora: datetime) -> dict | None:
    """Minutos con/sin luz en las últimas 24 h, solapando intervalos.

    None si no hay eventos, o si no hay ningún intervalo CORTE.
    """
    if not filas:
        return None
    return _ultimas_24h_tramos(_intervalos(filas), ahora)


def _leer_filas(con: sqlite3.Connection, clave: str) -> list[sqlite3.Row]:
    """Eventos de una señal en orden (momento, id); [] si no se pueden leer."""
    try:
        return con.execute(
            "SELECT id, tipo, momento_utc, duracion_min, origen FROM eventos "
            "WHERE circuito = ? ORDER BY momento_utc, id",
            (clave,),
        ).fetchall()
    except sqlite3.Error as exc:
        print(f"aviso: error leyendo eventos de {clave}: {exc}", file=sys.stderr)
        return []


def _circuito_vacio(clave: str, nombre: str, ahora: datetime) -> dict:
    """Circuito sin datos conocidos (sin base, sin eventos o sin leer)."""
    return {
        "clave": clave,
        "nombre": nombre,
        "nombre_visible": _nombre_visible(clave, nombre),
        "estado": "desconocido",
        "desde": None,
        "duracion_min": None,
        "ultimas_24h": None,
        "ultimos_eventos": [],
        "cortes_24h": 0,
        "serie_24h": [0] * 24,
        "dias_7": _dias_7([], ahora),
        "serie_7d": _serie_7d_circuito([], ahora),
        "promedio_apagon_min_24h": None,
        "promedio_apagon_min_7d": None,
        "calendario_28d": [[None] * 6 for _ in range(7)],
    }


def _circuito(con: sqlite3.Connection | None, clave: str, nombre: str,
              ahora: datetime,
              registro_eventos: list[tuple[datetime, str]] | None = None) -> dict:
    """Estado de un circuito desde la tabla eventos (o desconocido).

    Si se pasa ``registro_eventos`` se le añaden los (momento, tipo) del
    circuito en orden, para construir la ``series_7d`` global.
    """
    resultado: dict = _circuito_vacio(clave, nombre, ahora)
    if con is None:
        return resultado
    filas = _leer_filas(con, clave)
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

    eventos = [
        (_parse_fecha(fila["momento_utc"]), fila["tipo"]) for fila in filas
    ]
    if registro_eventos is not None:
        registro_eventos.extend(eventos)
    resultado["serie_7d"] = _serie_7d_circuito(eventos, ahora)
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
    resultado["promedio_apagon_min_24h"] = _promedio_apagon_min(
        tramos, inicio_24h, ahora
    )
    resultado["promedio_apagon_min_7d"] = _promedio_apagon_min(
        tramos, ahora - timedelta(days=7), ahora
    )
    resultado["calendario_28d"] = _calendario_28d(
        tramos, eventos[0][0] if eventos else None, ahora
    )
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


def _circuito_fusionado(
    con: sqlite3.Connection | None,
    senales: list[tuple[str, str]],
    nombre_unificado: str,
    ahora: datetime,
    registro_eventos: list[tuple[datetime, str]] | None = None,
) -> dict:
    """Un solo circuito para varias señales (mismo circuito físico).

    Clave = la de la primera señal; nombre = el unificado. Estado,
    intervalos y series salen del flujo último-evento-manda (ver
    ``_intervalos_ultimo_evento``): el evento más reciente entre
    todas las señales manda, igual que en el bot. ``ultimos_eventos``
    mezcla todas las señales (tope 10, más reciente primero) y cada
    evento lleva un campo extra ``circuito`` con la clave de origen.
    Los eventos sintéticos del flujo se añaden a ``registro_eventos``
    para que la ``series_7d`` global cuente este circuito fusionado
    como uno.
    """
    clave_principal = senales[0][0]
    resultado: dict = _circuito_vacio(clave_principal, nombre_unificado, ahora)
    if con is None:
        return resultado
    flujos: list[list[tuple[datetime, int, str]]] = []
    mezclados: list[tuple[datetime, int, dict]] = []
    secuencia = 0
    for clave_senal, _nombre_senal in senales:
        filas = _leer_filas(con, clave_senal)
        flujo: list[tuple[datetime, int, str]] = []
        for fila in filas:
            momento = _parse_fecha(fila["momento_utc"])
            flujo.append((momento, fila["id"], fila["tipo"]))
            mezclados.append(
                (
                    momento,
                    secuencia,
                    {
                        "tipo": fila["tipo"],
                        "momento": _iso(momento),
                        "duracion_min": fila["duracion_min"],
                        "origen": fila["origen"],
                        "circuito": clave_senal,
                    },
                )
            )
            secuencia += 1
        flujos.append(flujo)
    if not mezclados:
        return resultado

    tramos, sinteticos, estado, desde_dt = _intervalos_ultimo_evento(flujos)
    if registro_eventos is not None:
        registro_eventos.extend(sinteticos)
    resultado["estado"] = estado
    if desde_dt is not None and estado in ("sin_luz", "con_luz"):
        resultado["desde"] = _iso(desde_dt)
        minutos = int((ahora - desde_dt).total_seconds() // 60)
        resultado["duracion_min"] = max(0, minutos)
    resultado["ultimas_24h"] = _ultimas_24h_tramos(tramos, ahora)
    inicio_24h = ahora - timedelta(hours=24)
    resultado["cortes_24h"] = sum(
        1 for desde_tramo, _hasta in tramos if inicio_24h <= desde_tramo <= ahora
    )
    resultado["serie_24h"] = _serie_24h(tramos, ahora)
    resultado["dias_7"] = _dias_7(tramos, ahora)
    resultado["promedio_apagon_min_24h"] = _promedio_apagon_min(
        tramos, inicio_24h, ahora
    )
    resultado["promedio_apagon_min_7d"] = _promedio_apagon_min(
        tramos, ahora - timedelta(days=7), ahora
    )
    primer_evento = min(
        (flujo[0][0] for flujo in flujos if flujo), default=None
    )
    resultado["calendario_28d"] = _calendario_28d(
        tramos, primer_evento, ahora
    )
    resultado["serie_7d"] = _serie_7d_circuito(sinteticos, ahora)
    mezclados.sort(key=lambda item: (item[0], item[1]), reverse=True)
    resultado["ultimos_eventos"] = [evento for _m, _s, evento in mezclados[:10]]
    return resultado


def _suscripciones(
    ruta_bot: Path,
    mapas_por_canal: dict[str, dict[str, str]],
    claves_senales: list[str],
) -> dict[str, list[str]]:
    """Suscripciones por usuario con la clave hasheada (sha256 del id).

    Lee ``usuarios`` y ``suscripciones`` de bot.db (solo lectura). El
    rol ``owner`` queda suscrito automáticamente a TODOS los circuitos
    señal (``claves_senales``), pero NO a las vigilancias combinadas:
    esas son señal virtual solo para suscritos y al owner solo le
    aparecen con suscripción explícita en el bot. Cada clave de
    circuito va ya resuelta (``canal/clave_principal``): en un canal
    que unifica, cualquier señal suya mapea a la primera.
    Sin bot.db (o ante un error de lectura) devuelve {} sin romper el
    resto de la exportación. Nunca emite user_id en claro.
    """
    if not ruta_bot.is_file():
        return {}
    try:
        con = _conectar(ruta_bot)
    except sqlite3.Error as exc:
        print(f"aviso: no se pudo abrir {ruta_bot}: {exc}", file=sys.stderr)
        return {}
    try:
        usuarios = con.execute(
            "SELECT user_id, rol FROM usuarios ORDER BY user_id"
        ).fetchall()
        filas_subs = con.execute(
            "SELECT user_id, canal, senal FROM suscripciones "
            "ORDER BY user_id, canal, senal"
        ).fetchall()
    except sqlite3.Error as exc:
        print(f"aviso: error leyendo {ruta_bot}: {exc}", file=sys.stderr)
        return {}
    finally:
        con.close()

    owners = {
        fila["user_id"] for fila in usuarios if fila["rol"] == "owner"
    }
    por_usuario: dict[int, list[str]] = {fila["user_id"]: [] for fila in usuarios}
    for fila in filas_subs:
        user_id = fila["user_id"]
        canal_clave = fila["canal"]
        senal = fila["senal"]
        mapa = mapas_por_canal.get(canal_clave, {})
        clave_fusionada = mapa.get(senal, senal)
        clave_circuito = f"{canal_clave}/{clave_fusionada}"
        lista = por_usuario.setdefault(user_id, [])
        if clave_circuito not in lista:
            lista.append(clave_circuito)

    resultado: dict[str, list[str]] = {}
    for user_id in sorted(por_usuario):
        resumen = hashlib.sha256(str(user_id).encode("utf-8")).hexdigest()
        if user_id in owners:
            # Todos los circuitos señal + cualquier suscripción explícita
            # (p. ej. una vigilancia combinada a la que el dueño se suscribió).
            lista_owner = list(claves_senales)
            for clave in por_usuario[user_id]:
                if clave not in lista_owner:
                    lista_owner.append(clave)
            resultado[resumen] = lista_owner
        else:
            resultado[resumen] = list(por_usuario[user_id])
    return resultado


def generar(db_dir: Path, config_dir: Path, ahora: datetime,
            bot_db: Path | None = None) -> dict:
    """Construye el documento completo del panel.

    ``bot_db`` es la base de usuarios/suscripciones del bot; por
    defecto, ``<db_dir>/bot.db``.
    """
    canales: list[dict] = []
    eventos_por_circuito: list[list[tuple[datetime, str]]] = []
    mapas_por_canal: dict[str, dict[str, str]] = {}
    # Circuitos señal (sin vigilancias): lista automática del owner.
    claves_senales: list[str] = []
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
            mapa: dict[str, str] = {}
            if canal.get("unificar") and canal["circuitos"]:
                nombre_unificado = canal.get("nombre_unificado") or canal["nombre"]
                registro_fusion: list[tuple[datetime, str]] = []
                circuitos.append(
                    _circuito_fusionado(
                        con,
                        canal["circuitos"],
                        nombre_unificado,
                        ahora,
                        registro_fusion,
                    )
                )
                eventos_por_circuito.append(registro_fusion)
                clave_principal = canal["circuitos"][0][0]
                mapa = {
                    clave_senal: clave_principal
                    for clave_senal, _nombre_senal in canal["circuitos"]
                }
                claves_senales.append(f"{canal['clave']}/{clave_principal}")
            else:
                for clave, nombre in canal["circuitos"]:
                    registro = []
                    circuitos.append(_circuito(con, clave, nombre, ahora, registro))
                    eventos_por_circuito.append(registro)
                    mapa[clave] = clave
                    claves_senales.append(f"{canal['clave']}/{clave}")
            # Vigilancias combinadas del canal (p. ej. P314+P319): se
            # exportan como un circuito mas con su clave (los eventos
            # combinados estan en la tabla eventos bajo esa clave) y la
            # suscripcion del bot (canal/clave_vigilancia) resuelve a el.
            # No entran en claves_senales: el owner solo las ve con
            # suscripcion explicita (senal virtual solo para suscritos).
            for clave_vig, nombre_vig in canal.get("vigilancias") or []:
                if any(c["clave"] == clave_vig for c in circuitos):
                    continue
                registro = []
                circuitos.append(
                    _circuito(con, clave_vig, nombre_vig, ahora, registro)
                )
                eventos_por_circuito.append(registro)
                mapa[clave_vig] = clave_vig
            mapas_por_canal[canal["clave"]] = mapa
        finally:
            if con is not None:
                con.close()
        canales.append(
            {"clave": canal["clave"], "nombre": canal["nombre"], "circuitos": circuitos}
        )
    ruta_bot_db = bot_db if bot_db is not None else db_dir / "bot.db"
    return {
        "generado_en": _iso(ahora),
        "fuente": "Electric_bot · VPS",
        "canales": canales,
        "series_7d": _series_7d(eventos_por_circuito, ahora),
        "suscripciones": _suscripciones(
            ruta_bot_db, mapas_por_canal, claves_senales
        ),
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
        "--bot-db",
        default=None,
        help="Base de usuarios/suscripciones del bot "
        "(defecto: <db-dir>/bot.db)",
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
        bot_db=Path(args.bot_db).expanduser() if args.bot_db else None,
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
