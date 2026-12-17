/* Electric_bot panel v2 — dashboard Telegram Web App.
 * Lee data.json (contrato v1 + campos v2/v3 añadidos), pinta Dashboard
 * y detalle v3 por circuito. Gráficos con ECharts y iconos Lucide solo si el
 * CDN cargó (typeof): sin ellos la página muestra estado, 24 h y eventos.
 * Todo texto dinámico va por textContent/createElement (sin innerHTML).
 */
(function () {
  "use strict";

  var CAMPOS_TEMA = [
    "bg_color", "text_color", "hint_color", "link_color", "button_color",
    "button_text_color", "secondary_bg_color", "header_bg_color",
    "accent_text_color", "section_bg_color", "section_header_text_color",
    "subtitle_text_color", "destructive_text_color"
  ];

  /* ---------- Telegram ---------- */

  function aplicarTemaTelegram() {
    var tg = window.Telegram && window.Telegram.WebApp;
    if (!tg) return;
    CAMPOS_TEMA.forEach(function (clave) {
      var valor = tg.themeParams && tg.themeParams[clave];
      if (valor) {
        var nombre = "--tg-theme-" + clave.replace(/_/g, "-");
        document.documentElement.style.setProperty(nombre, valor);
      }
    });
  }

  function iniciarTelegram() {
    var tg = window.Telegram && window.Telegram.WebApp;
    if (!tg) return;
    if (typeof tg.ready === "function") tg.ready();
    if (typeof tg.expand === "function") tg.expand();
    aplicarTemaTelegram();
    if (typeof tg.onEvent === "function") {
      tg.onEvent("themeChanged", aplicarTemaTelegram);
    }
    if (tg.BackButton && typeof tg.BackButton.onClick === "function") {
      try { tg.BackButton.onClick(mostrarDashboard); } catch (e) { /* sin BackButton */ }
    }
  }

  function actualizarBackButton() {
    var tg = window.Telegram && window.Telegram.WebApp;
    if (!tg || !tg.BackButton) return;
    try {
      if (vistaActual === "detalle" && typeof tg.BackButton.show === "function") {
        tg.BackButton.show();
      } else if (typeof tg.BackButton.hide === "function") {
        tg.BackButton.hide();
      }
    } catch (e) { /* BackButton no disponible */ }
  }

  /* ---------- Constantes de presentación ---------- */

  var ESTADOS = {
    con_luz: { texto: "Con luz" },
    sin_luz: { texto: "Sin luz" },
    desconocido: { texto: "Desconocido" }
  };

  var ICONO_CANAL = { habana: "building-2", sierpe: "church", une: "mountain" };

  var FOTO_CANAL = {
    habana: "assets/habana.jpg",
    sierpe: "assets/sierpe.jpg",
    une: "assets/granma.jpg"
  };

  /* Tile de canal: gradiente+icono de fondo; la foto lo cubre si carga. */
  function rellenarTile(tile, claveCanal) {
    var conocida = ["habana", "sierpe", "une"].indexOf(claveCanal) >= 0;
    tile.className = conocida
      ? "tile-canal tile-" + claveCanal : "tile-canal tile-defecto";
    tile.appendChild(icono(ICONO_CANAL[claveCanal] || "zap", "icono"));
    var foto = FOTO_CANAL[claveCanal];
    if (foto) {
      var img = document.createElement("img");
      img.className = "tile-foto";
      img.alt = "";
      img.loading = "lazy";
      img.onerror = function () { img.remove(); };
      img.src = foto;
      tile.appendChild(img);
    }
  }

  /* Color estable por circuito (gráfico de carriles y sparklines).
   * El fusionado «La Sierpe» usa la clave principal C50: violeta.
   * P314+P319 es la vigilancia combinada de La Habana: rosa. */
  var CIRCUIT_COLORS = {
    A800: "#38bdf8",
    C50: "#a78bfa",
    "P314+P319": "#f472b6",
    MV: "#fbbf24"
  };
  /* Reserva cíclica para cualquier clave futura: se elige por hash
   * estable de la clave, así el carril y el sparkline coinciden
   * siempre sin llevar estado entre pintados. */
  var COLORES_RESERVA_CIRCUITO = [
    "#94a3b8", "#34d399", "#f472b6", "#60a5fa", "#fb923c", "#2dd4bf"
  ];

  function colorDeCircuito(clave) {
    if (CIRCUIT_COLORS[clave]) return CIRCUIT_COLORS[clave];
    var texto = String(clave || "");
    var suma = 0;
    for (var i = 0; i < texto.length; i++) {
      suma = (suma * 31 + texto.charCodeAt(i)) >>> 0;
    }
    return COLORES_RESERVA_CIRCUITO[suma % COLORES_RESERVA_CIRCUITO.length];
  }

  /* Nombre visible uniforme: viene del JSON («nombre_visible», calculado
   * en exportar_panel.py por clave de circuito; la fusionada usa la de
   * C50). Con un JSON anterior sin ese campo se degrada al nombre de la
   * config («nombre»). Nunca se usa la clave sola como título visible:
   * la clave queda solo para ids, colores y búsquedas internas. */
  function nombreVisibleCircuito(circuito) {
    if (!circuito) return "";
    if (typeof circuito.nombre_visible === "string" &&
        circuito.nombre_visible) {
      return circuito.nombre_visible;
    }
    if (typeof circuito.nombre === "string" && circuito.nombre) {
      return circuito.nombre;
    }
    return "";
  }

  /* Rótulo de carril/leyenda y de los gráficos de detalle: el mismo
   * nombre visible, para que ningún texto principal muestre la clave. */
  function nombreCortoCircuito(circuito) {
    return nombreVisibleCircuito(circuito);
  }

  /* Solo para el tooltip de ECharts (que inserta HTML): el rótulo y
   * la hora vienen del JSON; el color es de la paleta constante. */
  function escaparHtml(texto) {
    return String(texto).replace(/[&<>"']/g, function (c) {
      var mapa = {
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
      };
      return mapa[c];
    });
  }

  function colorConOpacidad(hex, alfa) {
    var r = parseInt(hex.slice(1, 3), 16);
    var g = parseInt(hex.slice(3, 5), 16);
    var b = parseInt(hex.slice(5, 7), 16);
    return "rgba(" + r + "," + g + "," + b + "," + alfa + ")";
  }

  /* assets/mapa_cuba.png está recortado a su contenido: el marco de la
   * imagen equivale a este bbox geográfico de la isla (misma proyección
   * equirectangular para los pines). */
  var BBOX_CUBA = { minLon: -84.95, maxLon: -74.13, minLat: 19.95, maxLat: 23.3 };
  /* Solo posición (y provincia de reserva): la etiqueta principal del
   * pin es el nombre_visible del circuito en los datos, sin mapa estático. */
  var PINES = {
    A800: { lat: 23.11, lon: -82.37, provincia: "La Habana" },
    C50: { lat: 21.93, lon: -79.44, provincia: "Sancti Spíritus / La Sierpe" },
    MV: { lat: 20.38, lon: -76.64, provincia: "Granma" }
    /* P314+P319 (vigilancia combinada de La Habana): sin pin propio,
     * comparte zona con A800; se ve en tarjetas, KPIs y gráficos. */
  };

  function proyectar(lon, lat) {
    return {
      x: ((lon - BBOX_CUBA.minLon) / (BBOX_CUBA.maxLon - BBOX_CUBA.minLon)) * 100,
      y: ((BBOX_CUBA.maxLat - lat) / (BBOX_CUBA.maxLat - BBOX_CUBA.minLat)) * 100
    };
  }

  /* ---------- Formatos ---------- */

  function minutosAhumanos(minutos) {
    var total = Math.max(0, Math.round(minutos));
    var dias = Math.floor(total / 1440);
    var resto = total % 1440;
    var horas = Math.floor(resto / 60);
    var mins = resto % 60;
    var partes = [];
    if (dias > 0) partes.push(dias + " d");
    if (horas > 0) partes.push(horas + " h");
    if (mins > 0 || partes.length === 0) partes.push(mins + " min");
    return partes.join(" ");
  }

  function haceTexto(fecha) {
    var diffMin = Math.floor((Date.now() - fecha.getTime()) / 60000);
    if (diffMin < 1) return "hace unos segundos";
    return "hace " + minutosAhumanos(diffMin);
  }

  function fechaLocal(fecha) {
    return new Intl.DateTimeFormat(undefined, {
      day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit"
    }).format(fecha);
  }

  function diaLocal(fecha) {
    return new Intl.DateTimeFormat(undefined, {
      day: "2-digit", month: "short"
    }).format(fecha);
  }

  function horaLocal(fecha) {
    return new Intl.DateTimeFormat(undefined, {
      day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit"
    }).format(fecha);
  }

  function parseFecha(texto) {
    if (!texto) return null;
    var fecha = new Date(texto);
    return isNaN(fecha.getTime()) ? null : fecha;
  }

  function esNumero(valor) { return typeof valor === "number" && isFinite(valor); }

  /* ---------- DOM helpers ---------- */

  var datos = null;
  var vistaActual = "dashboard";
  var circuitoActual = null;
  var rangoHistorial = "7d";
  var cargando = false;
  var historialChart = null;
  var diasChart = null;
  var detalleEstadoChart = null;
  var detalleDonutChart = null;
  var rangoDetalle = "7d";
  var sparkCharts = {}; /* clave de circuito -> instancia ECharts */

  /* Filtro por suscripciones (presentación): null = sin filtro (todo
   * visible); un Set (también vacío) = filtro aplicado y solo esas
   * claves «canal/circuito» son visibles. */
  var circuitosVisibles = null;
  var filtroAplicado = false;
  var hayIdentidad = false;
  var identidadPromise = null;

  /* sha256(str(user_id de Telegram)) en hex, o null si no hay
   * identidad utilizable (sin Telegram, sin usuario o sin
   * crypto.subtle). Nunca rechaza: ante cualquier error, null — la
   * carga de datos no debe bloquearse y se muestra todo. */
  function obtenerHashIdentidad() {
    if (identidadPromise) return identidadPromise;
    identidadPromise = new Promise(function (resolve) {
      try {
        var tg = window.Telegram && window.Telegram.WebApp;
        var usuario = tg && tg.initDataUnsafe && tg.initDataUnsafe.user;
        var id = usuario ? usuario.id : null;
        if (id == null || !window.crypto || !window.crypto.subtle ||
            typeof window.crypto.subtle.digest !== "function" ||
            typeof TextEncoder === "undefined") {
          resolve(null);
          return;
        }
        var bytes = new TextEncoder().encode(String(id));
        window.crypto.subtle.digest("SHA-256", bytes).then(function (buf) {
          var hex = Array.prototype.map.call(
            new Uint8Array(buf),
            function (b) { return ("0" + b.toString(16)).slice(-2); }
          ).join("");
          resolve(hex);
        }).catch(function () { resolve(null); });
      } catch (e) {
        resolve(null);
      }
    });
    return identidadPromise;
  }

  /* Aplica el filtro a partir del hash (o lo retira si no hay
   * identidad o el JSON no trae «suscripciones»: degradación a todo
   * visible). Con identidad y «suscripciones» presente, un hash sin
   * entrada visible equivale a cero circuitos suscritos. */
  function aplicarFiltro(hash) {
    hayIdentidad = !!hash;
    filtroAplicado = false;
    circuitosVisibles = null;
    if (!hash || !datos) return;
    var subs = datos.suscripciones;
    if (!subs || typeof subs !== "object" || Array.isArray(subs)) return;
    filtroAplicado = true;
    var lista = subs[hash];
    circuitosVisibles = new Set(
      Array.isArray(lista)
        ? lista.filter(function (x) { return typeof x === "string"; })
        : []
    );
    /* La v2 no persiste selección, pero una clave heredada de la v1
     * («panel-canal») no debe sobrevivir a un canal ya no visible. */
    try {
      var recordado = window.localStorage
        ? window.localStorage.getItem("panel-canal") : null;
      if (recordado) {
        var sigueVisible = false;
        circuitosVisibles.forEach(function (clave) {
          if (clave.indexOf(recordado + "/") === 0) sigueVisible = true;
        });
        if (!sigueVisible) window.localStorage.removeItem("panel-canal");
      }
    } catch (e) { /* sin storage: nada que limpiar */ }
  }

  function esVisible(canalClave, circuitoClave) {
    return !circuitosVisibles ||
      circuitosVisibles.has(canalClave + "/" + circuitoClave);
  }

  function el(id) { return document.getElementById(id); }

  function vaciar(nodo) {
    while (nodo && nodo.firstChild) nodo.removeChild(nodo.firstChild);
  }

  function crear(tag, clase, texto) {
    var nodo = document.createElement(tag);
    if (clase) nodo.className = clase;
    if (texto != null) nodo.textContent = texto;
    return nodo;
  }

  function parrafo(texto, clase) { return crear("p", clase, texto); }

  function icono(nombre, clase) {
    var i = document.createElement("i");
    i.setAttribute("data-lucide", nombre);
    if (clase) i.className = clase;
    i.setAttribute("aria-hidden", "true");
    return i;
  }

  function refrescarIconos() {
    if (typeof window.lucide !== "undefined" && window.lucide &&
        typeof window.lucide.createIcons === "function") {
      try { window.lucide.createIcons(); } catch (e) { /* iconos no críticos */ }
    }
  }

  function hayECharts() {
    return typeof window.echarts !== "undefined" && window.echarts &&
      typeof window.echarts.init === "function";
  }

  function textoTema() {
    var claro = window.matchMedia &&
      window.matchMedia("(prefers-color-scheme: dark)").matches;
    return claro ? "#e4e4e7" : "#27272a";
  }

  /* ---------- Datos ---------- */

  function listaCircuitos() {
    /* Con filtro aplicado, solo los circuitos visibles: de aquí salen
     * KPIs, navegación, tarjetas, sparklines y la búsqueda del mapa. */
    var lista = [];
    if (!datos || !datos.canales) return lista;
    datos.canales.forEach(function (canal) {
      (canal.circuitos || []).forEach(function (circuito) {
        if (esVisible(canal.clave, circuito.clave)) {
          lista.push({ canal: canal, circuito: circuito });
        }
      });
    });
    return lista;
  }

  function buscarCircuito(clave) {
    var encontrados = listaCircuitos().filter(function (item) {
      return item.circuito.clave === clave;
    });
    return encontrados.length ? encontrados[0] : null;
  }

  function infoEstado(circuito) {
    return ESTADOS[circuito.estado] || ESTADOS.desconocido;
  }

  function pildora(circuito) {
    var clase = ESTADOS[circuito.estado] ? circuito.estado : "desconocido";
    return crear("span", "estado-badge " + clase, infoEstado(circuito).texto);
  }

  function resumen24Texto(circuito) {
    var resumen = circuito.ultimas_24h;
    if (resumen && esNumero(resumen.con_luz_min) && esNumero(resumen.sin_luz_min)) {
      return "Últimas 24 h: " + minutosAhumanos(resumen.con_luz_min) +
        " con luz · " + minutosAhumanos(resumen.sin_luz_min) + " sin luz";
    }
    return "Últimas 24 h: sin datos.";
  }

  function duracionDestacada(circuito) {
    var desde = parseFecha(circuito.desde);
    if (circuito.estado === "sin_luz" && desde && esNumero(circuito.duracion_min)) {
      return minutosAhumanos(circuito.duracion_min) + " · Desde: " + fechaLocal(desde);
    }
    if (circuito.estado === "con_luz") return "Con Servicio";
    return "Sin datos";
  }

  /* ---------- Cabecera / actualizado ---------- */

  function pintarActualizado() {
    var textoMovil = "Sin datos todavía";
    var textoSidebar = "Sin datos todavía";
    if (datos && datos.generado_en) {
      var generado = parseFecha(datos.generado_en);
      if (generado) {
        textoMovil = "Actualizado " + haceTexto(generado) + " · " + fechaLocal(generado);
        textoSidebar = "En línea · Última actualización: " + fechaLocal(generado);
      } else {
        textoMovil = "Actualizado: " + datos.generado_en;
        textoSidebar = "En línea · Última actualización: " + datos.generado_en;
      }
    }
    var movil = el("actualizado");
    if (movil) movil.textContent = textoMovil;
    var sidebar = el("sidebar-actualizado");
    if (sidebar) sidebar.textContent = textoSidebar;
  }

  /* ---------- Navegación ---------- */

  function botonNavDashboard() {
    var boton = document.createElement("button");
    boton.type = "button";
    boton.className = "nav-btn" + (vistaActual === "dashboard" ? " activo" : "");
    boton.appendChild(icono("layout-dashboard", "icono"));
    boton.appendChild(crear("span", null, "Dashboard"));
    boton.addEventListener("click", mostrarDashboard);
    return boton;
  }

  function botonNavCircuito(item) {
    var circuito = item.circuito;
    var boton = document.createElement("button");
    boton.type = "button";
    var activo = vistaActual === "detalle" && circuitoActual === circuito.clave;
    boton.className = "nav-btn" + (activo ? " activo" : "");
    boton.appendChild(icono("zap", "icono"));
    boton.appendChild(crear("span", null, nombreVisibleCircuito(circuito)));
    var claseEstado = ESTADOS[circuito.estado] ? circuito.estado : "desconocido";
    boton.appendChild(crear("span", "nav-punto " + claseEstado));
    boton.addEventListener("click", function () { mostrarDetalle(circuito.clave); });
    return boton;
  }

  function pintarNavegacion() {
    var sidebar = el("nav-sidebar");
    var inferior = el("nav-inferior");
    vaciar(sidebar);
    vaciar(inferior);
    if (!datos) return;
    sidebar.appendChild(botonNavDashboard());
    inferior.appendChild(botonNavDashboard());
    listaCircuitos().forEach(function (item) {
      sidebar.appendChild(botonNavCircuito(item));
      inferior.appendChild(botonNavCircuito(item));
    });
    refrescarIconos();
  }

  /* ---------- Dashboard: KPIs ---------- */

  function pintarKPIs() {
    var circuitos = listaCircuitos().map(function (item) { return item.circuito; });
    var total = circuitos.length;
    var enServicio = circuitos.filter(function (c) { return c.estado === "con_luz"; }).length;
    var conApagon = circuitos.filter(function (c) { return c.estado === "sin_luz"; }).length;
    var duraciones = circuitos
      .filter(function (c) { return c.estado === "sin_luz" && esNumero(c.duracion_min); })
      .map(function (c) { return c.duracion_min; });
    function pct(n) { return total > 0 ? Math.round((n / total) * 100) + " %" : ""; }
    el("kpi-total").textContent = total > 0 ? String(total) : "—";
    el("kpi-en-servicio").textContent = total > 0 ? String(enServicio) : "—";
    el("kpi-en-servicio-pct").textContent = total > 0 ? pct(enServicio) : "";
    el("kpi-con-apagon").textContent = total > 0 ? String(conApagon) : "—";
    el("kpi-con-apagon-pct").textContent = total > 0 ? pct(conApagon) : "";
    el("kpi-tiempo-promedio").textContent = duraciones.length
      ? minutosAhumanos(duraciones.reduce(function (a, b) { return a + b; }, 0) / duraciones.length)
      : "—";
  }

  /* ---------- Dashboard: historial (ECharts, step) ---------- */

  /* Carriles del gráfico principal: UN carril por circuito VISIBLE
   * (listaCircuitos ya respeta el filtro por suscripción, con o sin
   * identidad), con su color estable y su «serie_7d» por circuito
   * alineada por instante. La serie global «series_7d» del JSON ya no
   * se usa aquí (sigue en el contrato por compatibilidad). */
  function carrilesDelHistorial() {
    var porCircuito = [];
    var vistos = {};
    var tiempos = [];
    listaCircuitos().forEach(function (item) {
      var mapa = {};
      var tienePuntos = false;
      var serieCircuito = Array.isArray(item.circuito.serie_7d)
        ? item.circuito.serie_7d : [];
      serieCircuito.forEach(function (punto) {
        if (!punto || typeof punto.t !== "string") return;
        tienePuntos = true;
        mapa[punto.t] = (punto.estado === "sin_luz" ||
          punto.estado === "con_luz") ? punto.estado : "desconocido";
        if (!vistos[punto.t]) {
          vistos[punto.t] = true;
          tiempos.push(punto.t);
        }
      });
      /* JSON viejo sin «serie_7d» (o serie vacía): se omite el
       * carril de ese circuito sin romper el gráfico ni la página. */
      if (!tienePuntos) return;
      porCircuito.push({
        circuito: item.circuito,
        nombreCorto: nombreCortoCircuito(item.circuito),
        color: colorDeCircuito(item.circuito.clave),
        mapa: mapa
      });
    });
    tiempos.sort();
    return { tiempos: tiempos, carriles: porCircuito };
  }

  /* Tramos de apagón (índices inclusivos) para las bandas de color. */
  function tramosApagon(estados) {
    var tramos = [];
    var inicio = null;
    estados.forEach(function (estado, idx) {
      if (estado === "sin_luz" && inicio === null) inicio = idx;
      if (estado !== "sin_luz" && inicio !== null) {
        tramos.push([inicio, idx - 1]);
        inicio = null;
      }
    });
    if (inicio !== null) tramos.push([inicio, estados.length - 1]);
    return tramos;
  }

  function pintarHistorial() {
    var contenedor = el("historial-chart");
    var fallback = el("historial-fallback");
    var datosCarriles = carrilesDelHistorial();
    if (!hayECharts() || datosCarriles.tiempos.length === 0) {
      fallback.hidden = false;
      contenedor.hidden = true;
      return;
    }
    fallback.hidden = true;
    contenedor.hidden = false;

    var tiempos = rangoHistorial === "24h" ? datosCarriles.tiempos.slice(-48)
      : rangoHistorial === "48h" ? datosCarriles.tiempos.slice(-96)
      : datosCarriles.tiempos;
    var etapas = tiempos.map(function (t) {
      var f = parseFecha(t);
      return f ? horaLocal(f) : String(t || "");
    });
    var carriles = datosCarriles.carriles.map(function (carril) {
      return {
        nombreCorto: carril.nombreCorto,
        color: carril.color,
        estados: tiempos.map(function (t) {
          return carril.mapa[t] || "desconocido";
        })
      };
    });
    var n = carriles.length;
    contenedor.style.height = (5.2 + n * 3.4).toFixed(1) + "rem";

    var series = carriles.map(function (carril, carrilIdx) {
      /* Una serie por carril, escalón sin suavizar: con luz, línea
       * tenue del color cerca de la base del carril (idx − 0,32);
       * en apagón, la línea sube dentro del carril y el corte se lee
       * como banda rellena intensa a todo lo ancho del carril
       * (markArea acotada al carril: el areaStyle de una línea
       * rellenaría hasta el eje inferior y se solaparía con los
       * carriles de abajo). Desconocido = hueco (null). */
      var bandas = tramosApagon(carril.estados).map(function (tramo) {
        var fin = tramo[1] + 1 < etapas.length ? tramo[1] + 1 : tramo[1];
        /* ±0,42 (no ±0,5): deja una calle fina entre carriles para
         * que dos bandas de circuitos distintos no se peguen. */
        return [{
          xAxis: etapas[tramo[0]], yAxis: carrilIdx - 0.42
        }, {
          xAxis: etapas[fin], yAxis: carrilIdx + 0.42
        }];
      });
      var serie = {
        name: carril.nombreCorto,
        type: "line",
        step: "end",          /* función escalón: sin suavizado cosmético */
        smooth: false,
        showSymbol: false,
        connectNulls: false,  /* desconocido = hueco, sin conectar */
        data: carril.estados.map(function (estado) {
          if (estado === "desconocido") return null;
          return carrilIdx + (estado === "sin_luz" ? 0.32 : -0.32);
        }),
        lineStyle: { color: carril.color, width: 2, opacity: 0.45 },
        itemStyle: { color: carril.color }
      };
      if (bandas.length) {
        serie.markArea = {
          silent: true,
          label: { show: false },
          itemStyle: {
            color: colorConOpacidad(carril.color, 0.5),
            borderWidth: 0
          },
          data: bandas
        };
      }
      return serie;
    });

    if (!historialChart) historialChart = window.echarts.init(contenedor);
    historialChart.setOption({
      animation: false,
      textStyle: { color: textoTema() },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "line" },
        formatter: function (params) {
          if (!params.length || params[0].dataIndex == null) return "";
          var idx = params[0].dataIndex;
          var lineas = [escaparHtml(params[0].name || "")];
          carriles.forEach(function (carril) {
            var estado = carril.estados[idx];
            var texto = estado === "sin_luz" ? "Sin luz"
              : estado === "con_luz" ? "Con luz" : "Desconocido";
            lineas.push(
              '<span style="display:inline-block;border-radius:50%;width:10px;height:10px;background:' +
              carril.color + ';"></span> ' + escaparHtml(carril.nombreCorto) + ": " + texto);
          });
          return lineas.join("<br>");
        }
      },
      legend: {
        type: "scroll",
        textStyle: { color: textoTema(), fontSize: 11 },
        data: carriles.map(function (carril) { return carril.nombreCorto; })
      },
      grid: { left: 8, right: 12, top: 34, bottom: 4, containLabel: true },
      xAxis: {
        type: "category",
        data: etapas,
        boundaryGap: false,
        /* Sin la línea del eje X: con el eje Y en −1..n, ECharts la
         * dibuja sobre el cero (el centro del primer carril). */
        axisLine: { show: false },
        axisLabel: { color: textoTema(), hideOverlap: true }
      },
      yAxis: {
        type: "value",
        /* Enteros de −1 a n: ECharts genera los ticks desde el
         * mínimo con el intervalo dado; con min −0,5 caerían en las
         * fronteras entre carriles y el rótulo quedaría corrido
         * medio carril. Así cada tick entero es el centro de un
         * carril (y el −1 y el n quedan sin rótulo). Sin splitLine:
         * una línea por tick cruzaría el centro de cada carril. */
        min: -1,
        max: n,
        interval: 1,
        axisLabel: {
          color: textoTema(),
          formatter: function (valor) {
            var idx = Math.round(valor);
            return idx >= 0 && idx < carriles.length
              ? carriles[idx].nombreCorto : "";
          }
        },
        splitLine: { show: false }
      },
      series: series
    }, true);
    try { historialChart.resize(); } catch (e) { /* noop */ }
  }

  /* ---------- Dashboard: mapa ---------- */

  function pintarMapa() {
    var contenedor = el("pines-mapa");
    vaciar(contenedor);
    Object.keys(PINES).forEach(function (clave) {
      var encontrado = buscarCircuito(clave);
      if (!encontrado) return;
      var def = PINES[clave];
      var circuito = encontrado.circuito;
      var pos = proyectar(def.lon, def.lat);
      var boton = document.createElement("button");
      boton.type = "button";
      var claseEstado = ESTADOS[circuito.estado] ? circuito.estado : "desconocido";
      boton.className = "pin " + claseEstado +
        (pos.x > 70 ? " pin--derecha" : pos.x < 30 ? " pin--izquierda" : "");
      boton.style.left = pos.x + "%";
      boton.style.top = pos.y + "%";
      var nombrePin = nombreVisibleCircuito(circuito);
      boton.setAttribute("aria-label", nombrePin || def.provincia);

      /* Etiqueta principal: el nombre visible. La línea de provincia
       * solo va si no duplica: los nombres del mapa ya traen la
       * provincia (…-La Habana, …-Sancti Spíritus, …-Granma), así que
       * con nombre_visible esa segunda línea se omite; sin él (JSON
       * viejo, nombre de config sin provincia) la provincia se conserva. */
      var etiqueta = crear("span", "pin-label");
      etiqueta.appendChild(crear("strong", null, nombrePin));
      var duplicaProvincia = !!nombrePin && !!(
        (def.provincia && nombrePin.indexOf(def.provincia) >= 0) ||
        (encontrado.canal && encontrado.canal.nombre &&
          nombrePin.indexOf(encontrado.canal.nombre) >= 0));
      if (def.provincia && !duplicaProvincia) {
        etiqueta.appendChild(document.createTextNode(def.provincia));
      }
      boton.appendChild(etiqueta);
      boton.appendChild(crear("span", "pin-dot"));
      boton.addEventListener("click", function () { mostrarDetalle(clave); });
      contenedor.appendChild(boton);
    });
  }

  /* ---------- Dashboard: tarjetas + sparkline ---------- */

  function destruirSparklines() {
    Object.keys(sparkCharts).forEach(function (clave) {
      try { sparkCharts[clave].dispose(); } catch (e) { /* ya destruido */ }
      delete sparkCharts[clave];
    });
  }

  function inicializarSparklines() {
    destruirSparklines();
    if (!hayECharts()) return;
    listaCircuitos().forEach(function (item) {
      var circuito = item.circuito;
      var contenedor = document.getElementById("spark-" + circuito.clave);
      var fallback = document.getElementById("spark-fallback-" + circuito.clave);
      if (!contenedor || !Array.isArray(circuito.serie_24h) ||
          circuito.serie_24h.length === 0) {
        return; /* se queda el fallback de texto */
      }
      if (!contenedor.offsetWidth && !contenedor.offsetHeight) return;
      /* Identidad consistente con el gráfico principal: siempre el
       * color del circuito; el área va más intensa si ahora sin luz. */
      var color = colorDeCircuito(circuito.clave);
      var opacidadArea = circuito.estado === "sin_luz" ? 0.55 : 0.3;
      var chart = window.echarts.init(contenedor);
      chart.setOption({
        animation: false,
        grid: { left: 0, right: 0, top: 4, bottom: 0, containLabel: false },
        xAxis: { type: "category", show: false, boundaryGap: false,
          data: circuito.serie_24h.map(function (_, i) { return i; }) },
        yAxis: { type: "value", show: false, max: 60 },
        tooltip: {
          trigger: "axis",
          formatter: function (params) {
            var valor = params.length ? params[0].value : 0;
            return valor + " min sin luz en esa hora";
          }
        },
        series: [{
          type: "line",
          step: "end",
          smooth: false,
          showSymbol: false,
          data: circuito.serie_24h.map(function (v) { return esNumero(v) ? v : 0; }),
          lineStyle: { color: color, width: 1.5 },
          itemStyle: { color: color },
          areaStyle: { color: color, opacity: opacidadArea }
        }]
      });
      sparkCharts[circuito.clave] = chart;
      if (fallback) fallback.hidden = true;
    });
  }

  function tarjetaDe(item) {
    var canal = item.canal;
    var circuito = item.circuito;
    var claseEstado = ESTADOS[circuito.estado] ? circuito.estado : "desconocido";

    var tarjeta = crear("article", "tarjeta tarjeta-circuito " + claseEstado);

    var cabecera = crear("div", "tarjeta-cabecera");
    var tile = crear("div", null);
    rellenarTile(tile, canal.clave);
    cabecera.appendChild(tile);

    var textoCab = crear("div", "tarjeta-cabecera-texto");
    textoCab.appendChild(crear("h3", null, nombreVisibleCircuito(circuito)));
    textoCab.appendChild(parrafo(canal.nombre || canal.clave, "canal-nombre oc-muted"));
    cabecera.appendChild(textoCab);
    cabecera.appendChild(pildora(circuito));
    tarjeta.appendChild(cabecera);

    tarjeta.appendChild(parrafo(duracionDestacada(circuito), "duracion-destacada"));

    var desde = parseFecha(circuito.desde);
    if (desde && circuito.estado === "con_luz") {
      tarjeta.appendChild(parrafo(
        "Con servicio desde: " + fechaLocal(desde) + " (" + haceTexto(desde) + ")",
        "oc-muted"));
    }
    tarjeta.appendChild(parrafo(resumen24Texto(circuito)));

    var spark = document.createElement("div");
    spark.className = "sparkline";
    spark.id = "spark-" + circuito.clave;
    spark.setAttribute("role", "img");
    spark.setAttribute("aria-label", "Minutos sin luz por hora en las últimas 24 horas");
    tarjeta.appendChild(spark);
    var fallback = parrafo(resumen24Texto(circuito), "spark-fallback oc-muted");
    fallback.id = "spark-fallback-" + circuito.clave;
    tarjeta.appendChild(fallback);

    var boton = crear("button", "oc-button btn-detalles", "Ver detalles →");
    boton.type = "button";
    boton.addEventListener("click", function () { mostrarDetalle(circuito.clave); });
    tarjeta.appendChild(boton);
    return tarjeta;
  }

  function pintarTarjetas() {
    var contenedor = el("tarjetas-circuitos");
    vaciar(contenedor);
    destruirSparklines();
    listaCircuitos().forEach(function (item) {
      contenedor.appendChild(tarjetaDe(item));
    });
    if (listaCircuitos().length === 0) {
      contenedor.appendChild(parrafo("Sin circuitos en los datos.", "oc-muted"));
    }
    refrescarIconos();
    if (vistaActual === "dashboard") inicializarSparklines();
  }

  /* ---------- Detalle ---------- */

  /* Banner del detalle: gradiente+icono de canal de fondo; la foto
   * (object-cover) lo cubre si carga y se retira si falla, dejando el
   * tile degradado. Misma idea que rellenarTile a ancho completo. */
  function fijarBannerDetalle(claveCanal) {
    var media = el("detalle-banner");
    if (!media) return;
    vaciar(media);
    var conocida = ["habana", "sierpe", "une"].indexOf(claveCanal) >= 0;
    media.className = "detalle-banner-media " + (conocida
      ? "tile-" + claveCanal : "tile-defecto");
    media.appendChild(icono(ICONO_CANAL[claveCanal] || "zap", "icono"));
    var foto = FOTO_CANAL[claveCanal];
    if (foto) {
      var img = document.createElement("img");
      img.className = "detalle-banner-foto";
      img.alt = "";
      img.loading = "lazy";
      img.onerror = function () { img.remove(); };
      img.src = foto;
      media.appendChild(img);
    }
    refrescarIconos();
  }

  function pintarKPIsDetalle(circuito) {
    var resumen = circuito.ultimas_24h;
    var tiene = !!(resumen && esNumero(resumen.con_luz_min) &&
      esNumero(resumen.sin_luz_min) &&
      (resumen.con_luz_min + resumen.sin_luz_min) > 0);
    var pctCon = tiene
      ? Math.round(resumen.con_luz_min /
        (resumen.con_luz_min + resumen.sin_luz_min) * 100)
      : null;
    el("detalle-kpi24-valor").textContent = tiene ? pctCon + " %" : "—";
    el("detalle-kpi24-barra-relleno").style.width = tiene ? pctCon + "%" : "0%";
    el("detalle-kpi-con-valor").textContent =
      tiene ? minutosAhumanos(resumen.con_luz_min) : "—";
    el("detalle-kpi-con-pct").textContent = tiene ? pctCon + " %" : "";
    el("detalle-kpi-sin-valor").textContent =
      tiene ? minutosAhumanos(resumen.sin_luz_min) : "—";
    el("detalle-kpi-sin-pct").textContent =
      tiene ? (100 - pctCon) + " %" : "";
    el("detalle-kpi-promedio").textContent =
      esNumero(circuito.promedio_apagon_min_24h)
        ? minutosAhumanos(circuito.promedio_apagon_min_24h) : "—";
  }

  /* Estado del circuito: la lógica de carriles del Dashboard, pero con
   * UN solo carril (este circuito, su color y su serie_7d). */
  function pintarEstadoCircuito(circuito) {
    var contenedor = el("detalle-estado-chart");
    var fallback = el("detalle-estado-fallback");
    var serie = Array.isArray(circuito.serie_7d) ? circuito.serie_7d : [];
    var mapa = {};
    var tiemposTodos = [];
    serie.forEach(function (punto) {
      if (!punto || typeof punto.t !== "string") return;
      mapa[punto.t] = (punto.estado === "sin_luz" ||
        punto.estado === "con_luz") ? punto.estado : "desconocido";
      tiemposTodos.push(punto.t);
    });
    if (!hayECharts() || tiemposTodos.length === 0) {
      fallback.hidden = false;
      fallback.textContent = "Sin historial disponible: " +
        resumen24Texto(circuito) + " · " + duracionDestacada(circuito);
      contenedor.hidden = true;
      return;
    }
    fallback.hidden = true;
    contenedor.hidden = false;
    if (!contenedor.offsetWidth && !contenedor.offsetHeight) return;
    tiemposTodos.sort();
    var tiempos = rangoDetalle === "24h" ? tiemposTodos.slice(-48)
      : rangoDetalle === "48h" ? tiemposTodos.slice(-96)
      : tiemposTodos;
    var etapas = tiempos.map(function (t) {
      var f = parseFecha(t);
      return f ? horaLocal(f) : String(t || "");
    });
    var estados = tiempos.map(function (t) {
      return mapa[t] || "desconocido";
    });
    var nombreCorto = nombreCortoCircuito(circuito);
    var color = colorDeCircuito(circuito.clave);
    var bandas = tramosApagon(estados).map(function (tramo) {
      var fin = tramo[1] + 1 < etapas.length ? tramo[1] + 1 : tramo[1];
      return [{
        xAxis: etapas[tramo[0]], yAxis: -0.42
      }, {
        xAxis: etapas[fin], yAxis: 0.42
      }];
    });
    var serieCarril = {
      name: nombreCorto,
      type: "line",
      step: "end",
      smooth: false,
      showSymbol: false,
      connectNulls: false,
      data: estados.map(function (estado) {
        if (estado === "desconocido") return null;
        return estado === "sin_luz" ? 0.32 : -0.32;
      }),
      lineStyle: { color: color, width: 2, opacity: 0.45 },
      itemStyle: { color: color }
    };
    if (bandas.length) {
      serieCarril.markArea = {
        silent: true,
        label: { show: false },
        itemStyle: {
          color: colorConOpacidad(color, 0.5),
          borderWidth: 0
        },
        data: bandas
      };
    }
    if (!detalleEstadoChart) {
      detalleEstadoChart = window.echarts.init(contenedor);
    }
    detalleEstadoChart.setOption({
      animation: false,
      textStyle: { color: textoTema() },
      tooltip: {
        trigger: "axis",
        formatter: function (params) {
          if (!params.length || params[0].dataIndex == null) return "";
          var idx = params[0].dataIndex;
          var estado = estados[idx];
          var texto = estado === "sin_luz" ? "Sin luz"
            : estado === "con_luz" ? "Con luz" : "Desconocido";
          return escaparHtml(params[0].name || "") + "<br>" +
            '<span style="display:inline-block;border-radius:50%;width:10px;height:10px;background:' +
            color + ';"></span> ' + escaparHtml(nombreCorto) + ": " + texto;
        }
      },
      grid: { left: 8, right: 12, top: 16, bottom: 4, containLabel: true },
      xAxis: {
        type: "category",
        data: etapas,
        boundaryGap: false,
        axisLine: { show: false },
        axisLabel: { color: textoTema(), hideOverlap: true }
      },
      yAxis: {
        type: "value",
        min: -1,
        max: 1,
        interval: 1,
        axisLabel: {
          color: textoTema(),
          formatter: function (valor) {
            return Math.round(valor) === 0 ? nombreCorto : "";
          }
        },
        splitLine: { show: false }
      },
      series: [serieCarril]
    }, true);
    try { detalleEstadoChart.resize(); } catch (e) { /* noop */ }
  }

  function pintarDonutResumen(circuito) {
    var contenedor = el("detalle-donut-chart");
    var fallback = el("detalle-donut-fallback");
    var leyenda = el("detalle-leyenda-donut");
    var centro = el("detalle-donut-pct");
    vaciar(leyenda);
    var resumen = circuito.ultimas_24h;
    var tiene = !!(resumen && esNumero(resumen.con_luz_min) &&
      esNumero(resumen.sin_luz_min) &&
      (resumen.con_luz_min + resumen.sin_luz_min) > 0);
    if (!tiene || !hayECharts()) {
      fallback.hidden = false;
      fallback.textContent = resumen24Texto(circuito);
      contenedor.hidden = true;
      centro.textContent = "—";
      return;
    }
    fallback.hidden = true;
    contenedor.hidden = false;
    if (!contenedor.offsetWidth && !contenedor.offsetHeight) return;
    var conMin = resumen.con_luz_min;
    var sinMin = resumen.sin_luz_min;
    var pctCon = Math.round(conMin / (conMin + sinMin) * 100);
    centro.textContent = pctCon + " %";
    [["Con luz", conMin, "#22c55e"], ["Sin luz", sinMin, "#ef4444"]]
      .forEach(function (item) {
        var parte = crear("span", null);
        var punto = crear("span", "detalle-leyenda-punto");
        punto.style.background = item[2];
        parte.appendChild(punto);
        parte.appendChild(document.createTextNode(
          item[0] + " · " + minutosAhumanos(item[1])));
        leyenda.appendChild(parte);
      });
    if (!detalleDonutChart) {
      detalleDonutChart = window.echarts.init(contenedor);
    }
    detalleDonutChart.setOption({
      animation: false,
      textStyle: { color: textoTema() },
      tooltip: {
        trigger: "item",
        formatter: function (params) {
          return escaparHtml(String(params.name || "")) + ": " +
            minutosAhumanos(esNumero(params.value) ? params.value : 0);
        }
      },
      series: [{
        name: "Últimas 24 h",
        type: "pie",
        radius: ["62%", "82%"],
        center: ["50%", "50%"],
        avoidLabelOverlap: true,
        label: { show: false },
        emphasis: { scale: false },
        data: [
          { name: "Con luz", value: conMin, itemStyle: { color: "#22c55e" } },
          { name: "Sin luz", value: sinMin, itemStyle: { color: "#ef4444" } }
        ]
      }]
    }, true);
    try { detalleDonutChart.resize(); } catch (e) { /* noop */ }
  }

  /* % con servicio por bucket de dias_7. Color semántico por % (verde
   * ≥80, ámbar ≥50, rojo <50): el % con servicio se lee igual en
   * cualquier circuito y el color del circuito ya va en «Estado». */
  function pintarServicio7(circuito) {
    var contenedor = el("detalle-chart-servicio7");
    var fallback = el("detalle-servicio7-fallback");
    var dias = Array.isArray(circuito.dias_7) ? circuito.dias_7 : [];
    var puntos = dias.map(function (d) {
      if (!d || !esNumero(d.con_luz_min) || !esNumero(d.sin_luz_min)) {
        return null;
      }
      var suma = d.con_luz_min + d.sin_luz_min;
      return suma > 0 ? Math.round(d.con_luz_min / suma * 100) : null;
    });
    var hayDatos = puntos.some(function (v) { return v !== null; });
    if (!hayECharts() || dias.length === 0 || !hayDatos) {
      fallback.hidden = false;
      fallback.textContent = dias.length
        ? "Sin datos de servicio en los últimos 7 días."
        : "Sin datos de los últimos 7 días.";
      contenedor.hidden = true;
      return;
    }
    fallback.hidden = true;
    contenedor.hidden = false;
    if (!contenedor.offsetWidth && !contenedor.offsetHeight) return;
    if (!diasChart) diasChart = window.echarts.init(contenedor);
    diasChart.setOption({
      animation: false,
      textStyle: { color: textoTema() },
      tooltip: {
        trigger: "axis",
        formatter: function (params) {
          if (!params.length) return "";
          var dato = dias[params[0].dataIndex];
          var f = dato ? parseFecha(dato.inicio) : null;
          var pct = esNumero(params[0].value)
            ? params[0].value + " % con servicio" : "Sin datos";
          return (f ? diaLocal(f) : "") + "\n" + pct +
            "\nCon luz: " + minutosAhumanos(
              dato && esNumero(dato.con_luz_min) ? dato.con_luz_min : 0) +
            "\nSin luz: " + minutosAhumanos(
              dato && esNumero(dato.sin_luz_min) ? dato.sin_luz_min : 0);
        }
      },
      grid: { left: 8, right: 12, top: 16, bottom: 4, containLabel: true },
      xAxis: {
        type: "category",
        data: dias.map(function (d) {
          var f = parseFecha(d.inicio);
          return f ? diaLocal(f) : String(d.inicio || "");
        }),
        axisLabel: { color: textoTema() }
      },
      yAxis: {
        type: "value",
        min: 0,
        max: 100,
        axisLabel: {
          color: textoTema(),
          formatter: function (v) { return v + " %"; }
        },
        splitLine: { lineStyle: { color: "rgba(148,163,184,0.25)" } }
      },
      series: [{
        name: "% con servicio",
        type: "bar",
        data: puntos,
        barMaxWidth: 44,
        itemStyle: {
          borderRadius: [4, 4, 0, 0],
          color: function (params) {
            var v = params.value;
            if (!esNumero(v)) return "rgba(148,163,184,0.4)";
            if (v >= 80) return "#22c55e";
            if (v >= 50) return "#f59e0b";
            return "#ef4444";
          }
        }
      }]
    }, true);
    try { diasChart.resize(); } catch (e) { /* noop */ }
  }

  function pintarCalendario(circuito) {
    var contenedor = el("detalle-calendario");
    var fallback = el("detalle-cal-fallback");
    var leyenda = el("detalle-cal-leyenda");
    vaciar(contenedor);
    var cal = circuito.calendario_28d;
    var valido = Array.isArray(cal) && cal.length === 7 &&
      cal.every(function (fila) {
        return Array.isArray(fila) && fila.length === 6 &&
          fila.every(function (v) { return v === null || esNumero(v); });
      });
    if (!valido) {
      fallback.hidden = false;
      fallback.textContent = "Sin datos de calendario de apagones.";
      leyenda.hidden = true;
      contenedor.hidden = true;
      return;
    }
    fallback.hidden = true;
    leyenda.hidden = false;
    contenedor.hidden = false;
    var diasSemana = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
    var bloques = ["00–04", "04–08", "08–12", "12–16", "16–20", "20–24"];
    var tabla = crear("div", "cal-tabla");
    tabla.appendChild(crear("span", "cal-encabezado", ""));
    bloques.forEach(function (bloque) {
      tabla.appendChild(crear("span", "cal-encabezado", bloque));
    });
    diasSemana.forEach(function (dia, f) {
      tabla.appendChild(crear("span", "cal-fila-etiqueta", dia));
      bloques.forEach(function (bloque, b) {
        var valor = cal[f][b];
        var clase;
        var texto;
        var descripcion;
        if (valor === null) {
          clase = "cal-sin-datos";
          texto = "—";
          descripcion = "sin datos";
        } else {
          clase = valor === 0 ? "cal-0"
            : valor < 50 ? "cal-bajo"
            : valor < 100 ? "cal-alto" : "cal-100";
          texto = valor + "%";
          descripcion = valor + " % sin luz";
        }
        var celda = crear("div", "cal-celda " + clase, texto);
        var etiqueta = dia + " " + bloque + ": " + descripcion;
        celda.setAttribute("title", etiqueta);
        celda.setAttribute("aria-label", etiqueta);
        celda.setAttribute("role", "img");
        tabla.appendChild(celda);
      });
    });
    contenedor.appendChild(tabla);
  }

  function pintarEventos(circuito) {
    var contenedor = el("detalle-eventos");
    vaciar(contenedor);
    var eventos = Array.isArray(circuito.ultimos_eventos) ? circuito.ultimos_eventos : [];
    if (eventos.length === 0) {
      contenedor.appendChild(parrafo("Sin eventos registrados.", "oc-muted"));
      return;
    }
    var lista = crear("ul", "eventos");
    eventos.forEach(function (evento) {
      var li = document.createElement("li");
      var textoTipo = evento.tipo === "CORTE" ? "Corte"
        : evento.tipo === "RESTABLECIMIENTO" ? "Restablecimiento"
        : String(evento.tipo || "");
      li.appendChild(crear("span", "evento-punto " + (
        evento.tipo === "CORTE" ? "corte"
        : evento.tipo === "RESTABLECIMIENTO" ? "restablecimiento" : "")));
      li.appendChild(crear("span", "tipo-corte", textoTipo));
      var momento = parseFecha(evento.momento);
      li.appendChild(crear("span", null,
        momento ? fechaLocal(momento) : String(evento.momento || "")));
      if (esNumero(evento.duracion_min)) {
        li.appendChild(crear("span", null, "duró " + minutosAhumanos(evento.duracion_min)));
      }
      if (evento.origen === "canal_estimado") {
        li.appendChild(crear("span", "origen", "(estimado)"));
      } else if (evento.origen && evento.origen !== "canal") {
        li.appendChild(crear("span", "origen", "(" + evento.origen + ")"));
      }
      if (evento.circuito && evento.circuito !== circuito.clave) {
        li.appendChild(crear("span", "origen", "· " + evento.circuito));
      }
      lista.appendChild(li);
    });
    contenedor.appendChild(lista);
  }

  function rellenarDetalle() {
    var encontrado = buscarCircuito(circuitoActual);
    if (!encontrado) return;
    var circuito = encontrado.circuito;

    el("detalle-nombre").textContent = nombreVisibleCircuito(circuito);
    el("detalle-canal").textContent = encontrado.canal.nombre || encontrado.canal.clave;
    fijarBannerDetalle(encontrado.canal.clave);

    var cajaPildora = el("detalle-pildora");
    vaciar(cajaPildora);
    cajaPildora.appendChild(pildora(circuito));

    var desde = parseFecha(circuito.desde);
    el("detalle-desde").textContent = desde
      ? duracionDestacada(circuito) + " · " + haceTexto(desde)
      : "Sin eventos registrados.";

    var generadoTxt = "Sin datos de actualización.";
    if (datos && datos.generado_en) {
      var generado = parseFecha(datos.generado_en);
      generadoTxt = generado
        ? "Actualizado " + fechaLocal(generado) + " · " + haceTexto(generado)
        : "Actualizado: " + datos.generado_en;
    }
    el("detalle-actualizado").textContent = generadoTxt;

    el("detalle-cortes24-texto").textContent =
      esNumero(circuito.cortes_24h)
        ? "Cortes en 24 h: " + String(circuito.cortes_24h) : "";
    pintarKPIsDetalle(circuito);
    pintarEventos(circuito);
    pintarCalendario(circuito);
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(function () {
        pintarEstadoCircuito(circuito);
        pintarDonutResumen(circuito);
        pintarServicio7(circuito);
      });
    } else {
      pintarEstadoCircuito(circuito);
      pintarDonutResumen(circuito);
      pintarServicio7(circuito);
    }
  }

  /* ---------- Vistas ---------- */

  /* Estado vacío (filtrado sin circuitos): sin tarjetas ni gráfica.
   * Devuelve true si quedó aplicado y oculta las dos vistas. */
  function pintarEstadoVacio() {
    var vacio = !!datos && filtroAplicado && listaCircuitos().length === 0;
    var nodo = el("sin-suscripciones");
    if (nodo) nodo.hidden = !vacio;
    if (vacio) {
      el("vista-dashboard").hidden = true;
      el("vista-detalle").hidden = true;
    }
    return vacio;
  }

  /* Nota al pie solo sin identidad Telegram (navegador o hash no
   * disponible); oculta si hubo filtro aplicado. */
  function pintarNotaSuscripciones() {
    var nota = el("nota-suscripciones");
    if (nota) nota.hidden = hayIdentidad || filtroAplicado;
  }

  function mostrarDashboard() {
    vistaActual = "dashboard";
    circuitoActual = null;
    el("vista-detalle").hidden = true;
    el("vista-dashboard").hidden = false;
    pintarEstadoVacio(); /* si está vacío, vuelve a ocultar el dashboard */
    actualizarBackButton();
    pintarNavegacion();
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(function () {
        if (historialChart) { try { historialChart.resize(); } catch (e) { /* noop */ } }
        inicializarSparklines();
      });
    } else {
      if (historialChart) { try { historialChart.resize(); } catch (e) { /* noop */ } }
      inicializarSparklines();
    }
    window.scrollTo(0, 0);
  }

  function mostrarDetalle(clave) {
    if (!buscarCircuito(clave)) { /* no visible con el filtro aplicado */
      mostrarDashboard();
      return;
    }
    vistaActual = "detalle";
    circuitoActual = clave;
    el("vista-dashboard").hidden = true;
    el("vista-detalle").hidden = false;
    actualizarBackButton();
    pintarNavegacion();
    rellenarDetalle();
    window.scrollTo(0, 0);
  }

  /* ---------- Carga / error ---------- */

  function mostrarError(mensaje) {
    el("estado-carga").hidden = true;
    el("error-texto").textContent = mensaje;
    el("error-caja").hidden = false;
  }

  function ocultarError() {
    el("error-caja").hidden = true;
    el("error-texto").textContent = "";
  }

  function fijarCargando(activo) {
    cargando = activo;
    el("btn-recargar").disabled = activo;
    el("estado-carga").hidden = !activo;
    el("estado-carga").textContent = activo ? "Cargando datos…" : "";
  }

  function pintarTodo() {
    /* Una selección en memoria (detalle abierto) solo se mantiene si
     * el circuito sigue visible con el filtro recién aplicado. */
    if (vistaActual === "detalle" && circuitoActual &&
        !buscarCircuito(circuitoActual)) {
      vistaActual = "dashboard";
      circuitoActual = null;
      el("vista-detalle").hidden = true;
      el("vista-dashboard").hidden = false;
    }
    pintarActualizado();
    pintarNavegacion();
    pintarKPIs();
    pintarHistorial();
    pintarMapa();
    pintarTarjetas();
    if (vistaActual === "detalle" && circuitoActual) rellenarDetalle();
    pintarEstadoVacio();
    pintarNotaSuscripciones();
    refrescarIconos();
  }

  function cargarDatos() {
    if (cargando) return;
    fijarCargando(true);
    ocultarError();
    fetch("data.json?t=" + Date.now(), { cache: "no-store" })
      .then(function (respuesta) {
        if (!respuesta.ok) throw new Error("HTTP " + respuesta.status);
        return respuesta.json();
      })
      .then(function (json) {
        if (!json || !Array.isArray(json.canales)) throw new Error("formato inesperado");
        datos = json;
        if (json.fuente) el("fuente").textContent = json.fuente;
        /* El hash de identidad es asíncrono y nunca rechaza (null si
         * falla): se espera antes de pintar para aplicar el filtro de
         * una sola vez, sin bloquear la carga si algo va mal. */
        return obtenerHashIdentidad().then(function (hash) {
          aplicarFiltro(hash);
          pintarTodo();
        });
      })
      .catch(function (err) {
        var detalle = err && err.message ? " (" + err.message + ")" : "";
        mostrarError("No se pudieron cargar los datos" + detalle +
          ". Revisa tu conexión y vuelve a intentarlo.");
      })
      .then(function () { fijarCargando(false); });
  }

  /* ---------- Acerca de ---------- */

  function abrirAcerca() { el("acerca-modal").hidden = false; }
  function cerrarAcerca() { el("acerca-modal").hidden = true; }

  /* ---------- Inicio ---------- */

  function iniciar() {
    iniciarTelegram();
    el("btn-recargar").addEventListener("click", cargarDatos);
    el("btn-reintentar").addEventListener("click", cargarDatos);
    el("btn-volver").addEventListener("click", mostrarDashboard);
    el("btn-acerca").addEventListener("click", abrirAcerca);
    el("btn-acerca-pie").addEventListener("click", abrirAcerca);
    el("btn-cerrar-acerca").addEventListener("click", cerrarAcerca);
    el("acerca-modal").addEventListener("click", function (evento) {
      if (evento.target === el("acerca-modal")) cerrarAcerca();
    });
    document.querySelectorAll("[data-rango]").forEach(function (boton) {
      boton.addEventListener("click", function () {
        rangoHistorial = boton.getAttribute("data-rango");
        document.querySelectorAll("[data-rango]").forEach(function (otro) {
          otro.setAttribute("aria-pressed",
            otro === boton ? "true" : "false");
        });
        pintarHistorial();
      });
    });
    document.querySelectorAll("[data-rango-detalle]").forEach(function (boton) {
      boton.addEventListener("click", function () {
        rangoDetalle = boton.getAttribute("data-rango-detalle");
        document.querySelectorAll("[data-rango-detalle]").forEach(function (otro) {
          otro.setAttribute("aria-pressed",
            otro === boton ? "true" : "false");
        });
        var encontrado = buscarCircuito(circuitoActual);
        if (encontrado) pintarEstadoCircuito(encontrado.circuito);
      });
    });
    var resizeTimer = null;
    window.addEventListener("resize", function () {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        [historialChart, diasChart, detalleEstadoChart, detalleDonutChart]
          .forEach(function (chart) {
          if (chart) { try { chart.resize(); } catch (e) { /* noop */ } }
        });
        Object.keys(sparkCharts).forEach(function (clave) {
          try { sparkCharts[clave].resize(); } catch (e) { /* noop */ }
        });
      }, 150);
    });
    setInterval(pintarActualizado, 30000);
    refrescarIconos();
    cargarDatos();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", iniciar);
  } else {
    iniciar();
  }
})();
