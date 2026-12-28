// test/grabacion.test.ts
// Prueba voz.ts de principio a fin sin micrófono ni clave de Groq.
// Un ffmpeg de mentira cambia el micrófono por un audio generado; el resto es real.
// Se ejecuta con: npm run test:audio (tarda cerca de un minuto)

import { spawn, execFileSync } from "node:child_process";
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(fileURLToPath(import.meta.url), "../..");
const TSX = import.meta.resolve("tsx");
const FFMPEG = execFileSync("which", ["ffmpeg"], { encoding: "utf-8" }).trim();
const TEMP = mkdtempSync(join(tmpdir(), "voz-test-"));

const PARO_POR_SILENCIO = "Silencio detectado";
const LLEGO_A_GROQ = "GROQ_API_KEY no está definida";

type Caso = {
  nombre: string;
  sonido: string; // expresión de ffmpeg: cuándo suena la "voz" (t = segundos)
  duracion: number; // del audio; siempre mayor que "hasta"
  desde: number; // la grabación debe durar entre "desde" y "hasta" segundos
  hasta: number;
  mensajes: string[];
  maximoMs?: number; // acorta el límite de 5 minutos para no esperarlo
  interrumpirA?: number;
};

const CASOS: Caso[] = [
  { nombre: "frase muy corta", sonido: "between(t,1.5,2.3)", duracion: 25, desde: 6, hasta: 12, mensajes: [PARO_POR_SILENCIO, LLEGO_A_GROQ] },
  { nombre: "pausa de 3 segundos no corta", sonido: "lt(t,2)+between(t,5,7)", duracion: 30, desde: 10, hasta: 18, mensajes: [PARO_POR_SILENCIO, LLEGO_A_GROQ] },
  { nombre: "tarda en empezar a hablar", sonido: "between(t,8,10)", duracion: 35, desde: 13, hasta: 21, mensajes: [PARO_POR_SILENCIO, LLEGO_A_GROQ] },
  { nombre: "habla más de 60 segundos", sonido: "lt(t,63)", duracion: 90, desde: 66, hasta: 76, mensajes: [PARO_POR_SILENCIO, LLEGO_A_GROQ] },
  { nombre: "los chasquidos no cuentan como voz", sonido: "lt(t,2)+lt(mod(t,3),0.004)", duracion: 30, desde: 5, hasta: 14, mensajes: [PARO_POR_SILENCIO, LLEGO_A_GROQ] },
  { nombre: "nadie habla (solo el chasquido del micrófono)", sonido: "between(t,0.3,0.7)", duracion: 90, desde: 59, hasta: 70, mensajes: ["No se detectó voz en 60 segundos", "no se transcribió nada"] },
  { nombre: "ruido constante llega al máximo", sonido: "1", duracion: 45, desde: 11, hasta: 22, mensajes: ["Límite de 5 minutos alcanzado"], maximoMs: 12_000 },
  { nombre: "interrupción apaga el micrófono", sonido: "1", duracion: 45, desde: 4, hasta: 12, mensajes: [], interrumpirA: 5 },
];

function crearFfmpegFalso(): string {
  const carpeta = join(TEMP, "bin");
  mkdirSync(carpeta);
  const ruta = join(carpeta, "ffmpeg");
  writeFileSync(ruta, `#!/bin/bash
args=()
while [ $# -gt 0 ]; do
  if [ "$1" = "-f" ] && [ "$2" = "avfoundation" ]; then args+=(-re); shift 2
  elif [ "$1" = "-i" ]; then args+=(-i "$AUDIO_SIMULADO"); shift 2
  else args+=("$1"); shift; fi
done
exec "${FFMPEG}" "\${args[@]}"
`);
  chmodSync(ruta, 0o755);
  return carpeta;
}

function sigueGrabando(carpeta: string): boolean {
  try {
    execFileSync("pgrep", ["-f", join(carpeta, "voz-temp.wav")]);
    return true;
  } catch {
    return false;
  }
}

async function probar(caso: Caso, indice: number, bin: string): Promise<string[]> {
  // Se copia el programa para que no lea el .env real ni llame a Groq
  const carpeta = join(TEMP, String(indice));
  mkdirSync(carpeta);
  copyFileSync(join(REPO, "groq-stt.ts"), join(carpeta, "groq-stt.ts"));
  writeFileSync(join(carpeta, "package.json"), '{"type":"module"}');
  let codigo = readFileSync(join(REPO, "voz.ts"), "utf-8");
  if (caso.maximoMs) {
    const original = "MAX_GRABACION_MS = 300_000";
    if (!codigo.includes(original)) return [`no se encontró "${original}" en voz.ts`];
    codigo = codigo.replace(original, `MAX_GRABACION_MS = ${caso.maximoMs}`);
  }
  writeFileSync(join(carpeta, "voz.ts"), codigo);

  const audio = join(carpeta, "simulado.wav");
  execFileSync(FFMPEG, ["-v", "error", "-f", "lavfi", "-i",
    `aevalsrc='0.2*sin(2764*t)*(${caso.sonido})':d=${caso.duracion}:s=16000`, "-ac", "1", audio]);

  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, AUDIO_SIMULADO: audio };
  delete env.GROQ_API_KEY;
  delete env.OPENCODE_VOZ_ESTADO;

  const inicio = Date.now();
  const proceso = spawn(process.execPath, ["--import", TSX, "voz.ts"], { cwd: carpeta, env, stdio: ["ignore", "ignore", "pipe"] });
  let salida = "";
  proceso.stderr.on("data", (d: Buffer) => (salida += d.toString()));
  if (caso.interrumpirA) setTimeout(() => proceso.kill("SIGTERM"), caso.interrumpirA * 1000);
  await new Promise((listo) => proceso.on("close", listo));
  const segundos = (Date.now() - inicio) / 1000;
  await new Promise((listo) => setTimeout(listo, 1000));

  const fallos: string[] = [];
  if (segundos < caso.desde || segundos > caso.hasta) {
    fallos.push(`duró ${segundos.toFixed(1)}s; se esperaba entre ${caso.desde} y ${caso.hasta}`);
  }
  for (const mensaje of caso.mensajes) {
    if (!salida.includes(mensaje)) fallos.push(`falta el mensaje "${mensaje}". Salida:\n${salida}`);
  }
  if (existsSync(join(carpeta, "voz-temp.wav"))) fallos.push("no se borró voz-temp.wav");
  if (sigueGrabando(carpeta)) fallos.push("ffmpeg sigue grabando");
  console.log(`${fallos.length ? "  ✗" : "  ✓"} ${caso.nombre} (${segundos.toFixed(1)}s)`);
  return fallos.map((f) => `${caso.nombre}: ${f}`);
}

try {
  const bin = crearFfmpegFalso();
  const fallos = (await Promise.all(CASOS.map((caso, i) => probar(caso, i, bin)))).flat();
  if (fallos.length) {
    console.error(`\n${fallos.join("\n")}`);
    process.exitCode = 1;
  } else {
    console.log("\nTodas las pruebas pasaron.");
  }
} finally {
  rmSync(TEMP, { recursive: true, force: true });
}
