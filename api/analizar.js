// TituloCheck 360 — Función de servidor (Vercel) que conecta con OpenRouter.
// La API key NUNCA está en el código: se lee de la variable de entorno OPENROUTER_API_KEY,
// que se configura en Vercel (Settings → Environment Variables) o en un archivo .env.local para pruebas.

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const MAX_CARACTERES = 30000; // evita enviar textos gigantes al modelo

const PROMPT_SISTEMA = `Eres TituloCheck 360, un sistema de IA experto en derecho registral e inmobiliario colombiano (Ley 1579 de 2012, Código Civil, Ley 258 de 1996, Ley 854 de 2003, Ley 70 de 1931, Ley 861 de 2003, Ley 675 de 2001).
Analiza el extracto de Certificado de Tradición y Libertad que te envía el usuario aplicando el principio de tracto sucesivo:
- Una hipoteca, embargo o limitación solo está CANCELADA si existe una anotación posterior que la cancele expresamente (código 0501 o similar); si no, está VIGENTE.
- Semáforo ROJO: embargo vigente, falsa tradición, prohibición de enajenar u objeto ilícito (art. 1521 C.C.).
- Semáforo AMARILLO: hipoteca vigente, afectación a vivienda familiar, patrimonio de familia u otra situación saneable.
- Semáforo VERDE: sin gravámenes ni limitaciones vigentes.
- Si un dato no aparece en el texto, escribe "No especificado". No inventes fechas, nombres ni actos.
Responde ÚNICAMENTE con un objeto JSON válido (sin texto adicional ni bloques de código) con esta estructura exacta:
{
  "inmueble": { "matricula": "...", "tipoInmueble": "...", "ubicacion": "...", "estadoGeneral": "..." },
  "semaforoRiesgo": "VERDE | AMARILLO | ROJO",
  "dictamen": "...",
  "titularActual": "...",
  "cadenaTradicion": ["..."],
  "limitacionesYGravamenes": [ { "tipo": "...", "estado": "VIGENTE | CANCELADA", "impacto": "..." } ],
  "recomendaciones": ["..."],
  "glosario": [ { "termino": "...", "definicion": "..." } ]
}`;

// Extrae el JSON aunque el modelo lo envuelva en ```json ... ``` o agregue texto alrededor
function extraerJSON(contenido) {
  const limpio = String(contenido || "").replace(/```json/gi, "").replace(/```/g, "").trim();
  const inicio = limpio.indexOf("{");
  const fin = limpio.lastIndexOf("}");
  if (inicio === -1 || fin === -1 || fin <= inicio) {
    throw new Error("El modelo no devolvió un JSON válido.");
  }
  return JSON.parse(limpio.slice(inicio, fin + 1));
}

// Garantiza que la respuesta tenga todos los campos que la interfaz necesita
function normalizar(d) {
  const texto = (v, porDefecto = "No especificado") => (typeof v === "string" && v.trim() ? v.trim() : porDefecto);
  const lista = (v) => (Array.isArray(v) ? v : []);
  const semaforo = String(d.semaforoRiesgo || "").toUpperCase();
  const inm = d.inmueble || {};
  return {
    inmueble: {
      matricula: texto(inm.matricula),
      tipoInmueble: texto(inm.tipoInmueble),
      ubicacion: texto(inm.ubicacion),
      estadoGeneral: texto(inm.estadoGeneral),
    },
    semaforoRiesgo: ["VERDE", "AMARILLO", "ROJO"].includes(semaforo) ? semaforo : "AMARILLO",
    dictamen: texto(d.dictamen, "El modelo no entregó un dictamen; revise el certificado con un abogado."),
    titularActual: texto(d.titularActual),
    cadenaTradicion: lista(d.cadenaTradicion).map(String),
    limitacionesYGravamenes: lista(d.limitacionesYGravamenes).map((g) => ({
      tipo: texto(g && g.tipo),
      estado: String(g && g.estado).toUpperCase() === "CANCELADA" ? "CANCELADA" : "VIGENTE",
      impacto: texto(g && g.impacto, ""),
    })),
    recomendaciones: lista(d.recomendaciones).map(String),
    glosario: lista(d.glosario).map((g) => ({
      termino: texto(g && (g.termino || g.t)),
      definicion: texto(g && (g.definicion || g.d), ""),
    })),
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Método no permitido. Use POST." });
  }

  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return res.status(500).json({
      error: "Falta la variable de entorno OPENROUTER_API_KEY en el servidor.",
    });
  }

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  const texto = String((body && body.texto) || "").trim();
  if (!texto) {
    return res.status(400).json({ error: "No se recibió el texto del certificado." });
  }
  if (texto.length > MAX_CARACTERES) {
    return res.status(413).json({ error: `El texto supera ${MAX_CARACTERES} caracteres.` });
  }

  // Modelo configurable por variable de entorno. Por defecto se usa el enrutador gratuito de OpenRouter,
  // que elige automáticamente un modelo gratuito disponible.
  const modelo = process.env.OPENROUTER_MODEL || "openrouter/free";
  const peticion = {
    model: modelo,
    messages: [
      { role: "system", content: PROMPT_SISTEMA },
      { role: "user", content: `Documento a analizar:\n${texto}` },
    ],
    temperature: 0.1,
  };
  // Si se eligió un modelo específico, el enrutador gratuito queda como respaldo
  if (modelo !== "openrouter/free") {
    peticion.models = [modelo, "openrouter/free"];
  }

  try {
    const r = await fetch(OPENROUTER_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://github.com/Beatrizmunozprieto/Estudio-de-T-tulos",
        "X-Title": "TituloCheck 360",
      },
      body: JSON.stringify(peticion),
    });

    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.error) {
      const msg = (data.error && data.error.message) || `OpenRouter respondió con estado ${r.status}`;
      return res.status(502).json({ error: `Error de OpenRouter: ${msg}` });
    }

    const contenido = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    const analisis = normalizar(extraerJSON(contenido));
    return res.status(200).json({ ...analisis, motor: `OpenRouter (${data.model || modelo})` });
  } catch (err) {
    return res.status(502).json({ error: `No se pudo obtener respuesta del modelo: ${err.message}` });
  }
};
