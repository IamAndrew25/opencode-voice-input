// voz.ts
// Orquestador: graba audio del microfono y lo transcribe con Groq.
// Un solo punto de entrada para el command /voz de opencode.
// Uso: tsx voz.ts

import { transcribe } from "./groq-stt.ts";
import { spawn } from "node:child_process";
import { unlinkSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const TEMP_AUDIO = resolve("voz-temp.wav");

function grabarAudio(): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stderr.write("🎙️  Grabando... (hablá; se corta solo tras 5 seg de silencio)\n");

    const ffmpeg = spawn(
      "ffmpeg",
      [
        "-y",
        "-f", "avfoundation",
        "-i", ":0",
        "-ar", "16000",
        "-ac", "1",
        "-c:a", "pcm_s16le",
        "-af", "silencedetect=n=-35dB:d=5",
        // Tope propio de ffmpeg, por si este programa muere sin poder cerrarlo
        "-t", "305",
        TEMP_AUDIO,
      ],
      { stdio: ["pipe", "ignore", "pipe"] }
    );

    const MAX_SIN_VOZ_MS = 60_000;
    const MAX_GRABACION_MS = 300_000;
    // Un silencio que empieza antes de este segundo significa "todavía no habló"
    const INICIO_SIN_VOZ_S = 0.5;

    let esperandoVoz = false;
    let detenido = false;

    const detener = (motivo: string) => {
      if (detenido) return;
      detenido = true;
      process.stderr.write(motivo);
      ffmpeg.kill("SIGINT");
    };

    // Si interrumpen el programa, apagar el micrófono y borrar el audio
    const interrumpir = () => {
      ffmpeg.kill("SIGINT");
      if (existsSync(TEMP_AUDIO)) unlinkSync(TEMP_AUDIO);
      process.exit(130);
    };
    const SENALES = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    for (const senal of SENALES) process.once(senal, interrumpir);

    const timerSinVoz = setTimeout(() => {
      if (esperandoVoz) detener("⏱️  No se detectó voz en 60 segundos, parando grabación...\n");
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
        // ffmpeg imprime "silence_start: 5.2" tras 5 segundos seguidos de silencio
        const inicio = linea.match(/silence_start: (-?[\d.]+)/);
        if (inicio) {
          if (Number(inicio[1]) < INICIO_SIN_VOZ_S) esperandoVoz = true;
          else detener("🔇 Silencio detectado, parando grabación...\n");
        } else if (linea.includes("silence_end")) {
          esperandoVoz = false;
        }
      }
    });

    ffmpeg.on("close", (code) => {
      clearTimeout(timerSinVoz);
      clearTimeout(timerMaximo);
      for (const senal of SENALES) process.off(senal, interrumpir);
      // ffmpeg contesta 255 o 0 cuando se lo mata con SIGINT
      if (code === 0 || code === 255 || code === null) {
        resolve();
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

  await grabarAudio();

  if (!existsSync(TEMP_AUDIO)) {
    throw new Error("El archivo de audio no se creó. ¿Tenés permiso de micro?");
  }

  process.stderr.write("⏳ Transcribiendo con Groq...\n");
  const texto = await transcribe(TEMP_AUDIO);

  // Limpia el temp
  unlinkSync(TEMP_AUDIO);

  // Output del texto a stdout (para que opencode lo capture)
  process.stdout.write(texto);
}

main().catch((err) => {
  process.stderr.write(`❌ Error: ${err.message}\n`);
  process.exit(1);
});
