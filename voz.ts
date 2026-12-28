// voz.ts
// Orquestador: graba audio del microfono y lo transcribe con Groq.
// Un solo punto de entrada para el command /voz de opencode.
// Uso: tsx voz.ts

import { transcribe } from "./groq-stt.ts";
import { spawn } from "node:child_process";
import { unlinkSync, existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const TEMP_AUDIO = resolve("voz-temp.wav");

// Le cuenta el estado al plugin de opencode, que lo muestra en pantalla.
// Sin plugin (por ejemplo, en la terminal) no hace nada.
function avisar(estado: "escuchando" | "transcribiendo" | "listo" | "error") {
  const archivo = process.env.OPENCODE_VOZ_ESTADO;
  if (!archivo) return;
  try {
    writeFileSync(archivo, estado);
  } catch {
    // El aviso es opcional: nunca debe interrumpir la grabación
  }
}

// ffmpeg mide el volumen medio cada 100 ms. Se usa la media y no los picos para
// que un ruido suelto (una tecla, un golpe) no cuente como voz.
const UMBRAL_VOZ_DB = -42;
const TRAMOS_POR_SEGUNDO = 10;
const SILENCIO_S = 4;
// Algunos micrófonos (sobre todo Bluetooth) hacen un chasquido al encenderse
const ARRANQUE_S = 1;
const MEDIR_VOLUMEN = [
  "aresample=16000",
  "asetnsamples=1600",
  "astats=metadata=1:reset=1",
  "ametadata=print:key=lavfi.astats.Overall.RMS_level:file=pipe\\\\:2:direct=1",
].join(",");

// Devuelve true si se detectó voz en la grabación
function grabarAudio(): Promise<boolean> {
  return new Promise((resolve, reject) => {
    process.stderr.write(`🎙️  Grabando... (hablá; se corta solo tras ${SILENCIO_S} seg de silencio)\n`);

    const ffmpeg = spawn(
      "ffmpeg",
      [
        "-y",
        "-f", "avfoundation",
        // El micrófono elegido en Ajustes del Sistema → Sonido → Entrada
        "-i", ":default",
        "-ar", "16000",
        "-ac", "1",
        "-c:a", "pcm_s16le",
        "-af", MEDIR_VOLUMEN,
        // Tope propio de ffmpeg, por si este programa muere sin poder cerrarlo
        "-t", "305",
        TEMP_AUDIO,
      ],
      { stdio: ["pipe", "ignore", "pipe"] }
    );

    const MAX_SIN_VOZ_MS = 60_000;
    const MAX_GRABACION_MS = 300_000;

    let tramos = 0;
    let huboVoz = false;
    let tramosFuertes = 0; // seguidos, por encima del umbral
    let tramosEnSilencio = 0; // desde la última vez que hubo voz
    let detenido = false;

    const detener = (motivo: string) => {
      if (detenido) return;
      detenido = true;
      process.stderr.write(motivo);
      ffmpeg.kill("SIGINT");
    };

    // Si interrumpen el programa, apagar el micrófono y borrar el audio
    const interrumpir = () => {
      avisar("error");
      ffmpeg.kill("SIGINT");
      if (existsSync(TEMP_AUDIO)) unlinkSync(TEMP_AUDIO);
      process.exit(130);
    };
    const SENALES = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    for (const senal of SENALES) process.once(senal, interrumpir);

    const timerSinVoz = setTimeout(() => {
      if (!huboVoz) detener("⏱️  No se detectó voz en 60 segundos, parando grabación...\n");
    }, MAX_SIN_VOZ_MS);

    const timerMaximo = setTimeout(() => {
      detener("⏱️  Límite de 5 minutos alcanzado, puede faltar texto al final.\n");
    }, MAX_GRABACION_MS);

    let pendiente = "";
    ffmpeg.stderr.on("data", (data: Buffer) => {
      // Un mensaje puede llegar cortado: se guarda la última línea incompleta
      const lineas = (pendiente + data.toString()).split(/[\r\n]+/);
      pendiente = lineas.pop() ?? "";
      for (const linea of lineas) {
        const medida = linea.match(/RMS_level=(\S+)/);
        if (!medida) continue;

        // Se ignora el arranque y después se avisa de que ya se puede hablar
        tramos++;
        if (tramos <= ARRANQUE_S * TRAMOS_POR_SEGUNDO) continue;
        if (tramos === ARRANQUE_S * TRAMOS_POR_SEGUNDO + 1) avisar("escuchando");

        // Silencio absoluto llega como "-inf": Number da NaN y no supera el umbral
        tramosFuertes = Number(medida[1]) > UMBRAL_VOZ_DB ? tramosFuertes + 1 : 0;
        tramosEnSilencio++;
        if (tramosFuertes >= 2) {
          huboVoz = true;
          tramosEnSilencio = 0;
        }
        if (huboVoz && tramosEnSilencio >= SILENCIO_S * TRAMOS_POR_SEGUNDO) {
          detener("🔇 Silencio detectado, parando grabación...\n");
        }
      }
    });

    ffmpeg.on("close", (code) => {
      clearTimeout(timerSinVoz);
      clearTimeout(timerMaximo);
      for (const senal of SENALES) process.off(senal, interrumpir);
      // ffmpeg contesta 255 o 0 cuando se lo mata con SIGINT
      if (code === 0 || code === 255 || code === null) {
        resolve(huboVoz);
      } else {
        reject(new Error(`ffmpeg terminó con código ${code}`));
      }
    });

    ffmpeg.on("error", (err: Error) => {
      clearTimeout(timerSinVoz);
      clearTimeout(timerMaximo);
      reject(err);
    });
  });
}

async function main() {
  // Limpia temp anterior si quedó
  if (existsSync(TEMP_AUDIO)) {
    unlinkSync(TEMP_AUDIO);
  }

  let texto: string;
  try {
    const huboVoz = await grabarAudio();

    if (!existsSync(TEMP_AUDIO)) {
      throw new Error("El archivo de audio no se creó. ¿Tenés permiso de micro?");
    }
    // Whisper inventa frases cuando recibe silencio, así que no se le envía
    if (!huboVoz) {
      throw new Error("No se detectó voz, no se transcribió nada.");
    }

    avisar("transcribiendo");
    process.stderr.write("⏳ Transcribiendo con Groq...\n");
    texto = await transcribe(TEMP_AUDIO);
  } finally {
    // Borra el audio siempre, también si algo falla
    if (existsSync(TEMP_AUDIO)) unlinkSync(TEMP_AUDIO);
  }

  // Output del texto a stdout (para que opencode lo capture)
  avisar("listo");
  process.stdout.write(texto);
}

main().catch((err) => {
  avisar("error");
  process.stderr.write(`❌ Error: ${err.message}\n`);
  // Con un prompt vacío, el agente de opencode empieza a actuar por su cuenta
  process.stdout.write(
    `La entrada de voz falló: ${err.message} ` +
    "No uses herramientas ni hagas cambios. Solo avisale al usuario de este error."
  );
  process.exit(1);
});
