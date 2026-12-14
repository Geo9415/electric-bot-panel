/* Electric_bot panel — Telegram Web App, JS vanilla sin dependencias.
 * Lee data.json (contrato en README.md), lo pinta por canal/circuito y
 * usa themeParams de Telegram con fallback para navegador normal.
 */
(function () {
  "use strict";

  var CAMPOS_TEMA = [
    "bg_color", "text_color", "hint_color", "link_color", "button_color",
    "button_text_color", "secondary_bg_color", "header_bg_color",
    "accent_text_color", "section_bg_color", "section_header_text_color",
    "subtitle_text_color", "destructive_text_color"
  ];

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

  function parseFecha(texto) {
    if (!texto) return null;
    var fecha = new Date(texto);
    return isNaN(fecha.getTime()) ? null : fecha;
  }

  /* ---------- Estado de la vista ---------- */

  var datos = null;
  var canalActual = null;
  var cargando = false;

  function el(id) { return document.getElementById(id); }

  function vaciar(nodo) {
    while (nodo.firstChild) nodo.removeChild(nodo.firstChild);
  }

  function parrafo(texto, clase) {
    var p = document.createElement("p");
    if (clase) p.className = clase;
    p.textContent = texto;
    return p;
  }

  function pintarActualizado() {
    var nodo = el("actualizado");
    if (!datos || !datos.generado_en) {
      nodo.textContent = "Sin datos todavía";
      return;
    }
    var generado = parseFecha(datos.generado_en);
    if (!generado) {
      nodo.textContent = "Actualizado: " + datos.generado_en;
      return;
    }
    nodo.textContent = "Actualizado " + haceTexto(generado) +
      " · " + fechaLocal(generado);
  }

  function guardarCanal(clave) {
    canalActual = clave;
    try { localStorage.setItem("panel-canal", clave); } catch (e) { /* sin storage */ }
  }

  function canalGuardado() {
    try { return localStorage.getItem("panel-canal"); } catch (e) { return null; }
  }

  function pintarSelector() {
    var nav = el("selector-canal");
    vaciar(nav);
    if (!datos || !datos.canales) return;
    datos.canales.forEach(function (canal) {
      var boton = document.createElement("button");
      boton.type = "button";
      boton.textContent = canal.nombre || canal.clave;
      boton.setAttribute(
        "aria-pressed", canal.clave === canalActual ? "true" : "false"
      );
      boton.addEventListener("click", function () {
        guardarCanal(canal.clave);
        pintarSelector();
        pintarCircuitos();
      });
      nav.appendChild(boton);
    });
  }

  var ESTADOS = {
    con_luz: { icono: "💡", texto: "Con luz" },
    sin_luz: { icono: "🌑", texto: "Sin luz" },
    desconocido: { icono: "❓", texto: "Desconocido" }
  };

  function tarjetaDe(circuito) {
    var tarjeta = document.createElement("section");
    tarjeta.className = "tarjeta";

    var titulo = document.createElement("h2");
    titulo.textContent = circuito.nombre || circuito.clave;
    tarjeta.appendChild(titulo);

    var estado = ESTADOS[circuito.estado] || ESTADOS.desconocido;
    var insignia = document.createElement("span");
    insignia.className = "estado-badge " + circuito.estado;
    insignia.textContent = estado.icono + " " + estado.texto;
    tarjeta.appendChild(insignia);

    var desde = parseFecha(circuito.desde);
    if (desde) {
      var lineaDesde = document.createElement("p");
      var etiqueta = document.createElement("span");
      etiqueta.className = "etiqueta";
      etiqueta.textContent = "Desde: ";
      lineaDesde.appendChild(etiqueta);
      lineaDesde.appendChild(
        document.createTextNode(fechaLocal(desde) + " (" + haceTexto(desde) + ")")
      );
      tarjeta.appendChild(lineaDesde);
    } else if (circuito.estado === "desconocido") {
      tarjeta.appendChild(parrafo("Sin eventos registrados.", "etiqueta"));
    }

    var resumen = circuito.ultimas_24h;
    if (resumen && typeof resumen.con_luz_min === "number" &&
        typeof resumen.sin_luz_min === "number") {
      var linea24 = document.createElement("p");
      var etiqueta24 = document.createElement("span");
      etiqueta24.className = "etiqueta";
      etiqueta24.textContent = "Últimas 24 h: ";
      linea24.appendChild(etiqueta24);
      linea24.appendChild(document.createTextNode(
        minutosAhumanos(resumen.con_luz_min) + " con luz · " +
        minutosAhumanos(resumen.sin_luz_min) + " sin luz"
      ));
      tarjeta.appendChild(linea24);
    } else {
      tarjeta.appendChild(parrafo("Últimas 24 h: sin datos.", "etiqueta"));
    }

    if (circuito.ultimos_eventos && circuito.ultimos_eventos.length > 0) {
      var lista = document.createElement("ul");
      lista.className = "eventos";
      circuito.ultimos_eventos.slice(0, 5).forEach(function (evento) {
        var li = document.createElement("li");
        var tipo = document.createElement("span");
        tipo.className = "tipo-corte";
        tipo.textContent = evento.tipo === "CORTE" ? "🔴 Corte"
          : evento.tipo === "RESTABLECIMIENTO" ? "🟢 Restablecimiento"
          : String(evento.tipo || "");
        li.appendChild(tipo);

        var momento = parseFecha(evento.momento);
        var hora = document.createElement("span");
        hora.textContent = momento ? fechaLocal(momento) : String(evento.momento || "");
        li.appendChild(hora);

        if (typeof evento.duracion_min === "number") {
          var dur = document.createElement("span");
          dur.textContent = "duró " + minutosAhumanos(evento.duracion_min);
          li.appendChild(dur);
        }

        if (evento.origen && evento.origen !== "canal") {
          var origen = document.createElement("span");
          origen.className = "origen";
          origen.textContent = "(" + evento.origen + ")";
          li.appendChild(origen);
        }
        lista.appendChild(li);
      });
      tarjeta.appendChild(lista);
    }
    return tarjeta;
  }

  function pintarCircuitos() {
    var contenedor = el("circuitos");
    vaciar(contenedor);
    if (!datos || !datos.canales) return;
    var canal = datos.canales.filter(function (c) {
      return c.clave === canalActual;
    })[0];
    if (!canal) return;
    (canal.circuitos || []).forEach(function (circuito) {
      contenedor.appendChild(tarjetaDe(circuito));
    });
    if (!canal.circuitos || canal.circuitos.length === 0) {
      contenedor.appendChild(parrafo("Este canal no tiene circuitos.", "oc-muted"));
    }
  }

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
    el("estado-carga").hidden = activo ? false : true;
    el("estado-carga").textContent = activo ? "Cargando datos…" : "";
  }

  function cargarDatos() {
    if (cargando) return;
    fijarCargando(true);
    ocultarError();
    var url = "data.json?t=" + Date.now();
    fetch(url, { cache: "no-store" })
      .then(function (respuesta) {
        if (!respuesta.ok) {
          throw new Error("HTTP " + respuesta.status);
        }
        return respuesta.json();
      })
      .then(function (json) {
        if (!json || !Array.isArray(json.canales)) {
          throw new Error("formato inesperado");
        }
        datos = json;
        if (json.fuente) el("fuente").textContent = json.fuente;
        var guardado = canalGuardado();
        var existe = json.canales.some(function (c) { return c.clave === guardado; });
        if (!existe) {
          canalActual = json.canales.length > 0 ? json.canales[0].clave : null;
        } else {
          canalActual = guardado;
        }
        pintarActualizado();
        pintarSelector();
        pintarCircuitos();
      })
      .catch(function (err) {
        var detalle = err && err.message ? " (" + err.message + ")" : "";
        mostrarError(
          "No se pudieron cargar los datos" + detalle +
          ". Revisa tu conexión y vuelve a intentarlo."
        );
      })
      .then(function () {
        fijarCargando(false);
      });
  }

  function iniciar() {
    iniciarTelegram();
    el("btn-recargar").addEventListener("click", cargarDatos);
    el("btn-reintentar").addEventListener("click", cargarDatos);
    // El "hace X" de la cabecera se refresca sin volver a pedir el JSON.
    setInterval(pintarActualizado, 30000);
    cargarDatos();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", iniciar);
  } else {
    iniciar();
  }
})();
