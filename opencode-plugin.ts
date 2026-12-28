// opencode-plugin.ts
// Plugin de opencode: muestra en pantalla en qué estado está /voz.
// opencode no enseña los mensajes de un comando mientras se ejecuta, así que
// voz.ts escribe su estado en un archivo y este plugin lo muestra como aviso.
// Lo instala setup.sh en ~/.config/opencode/plugins/

import { mkdtempSync, readFileSync, rmSync, watch } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Variante = "info" | "success" | "warning" | "error";
type Aviso = { message: string; variant: Variante; duration: number };
type Cliente = { tui: { showToast(opciones: { body: Aviso }): Promise<unknown> } };

const AVISOS: Record<string, Aviso> = {
  // Dura lo mismo que la grabación más larga; el siguiente aviso lo reemplaza
  escuchando: { message: "🔴 Escuchando... habla ya", variant: "info", duration: 305_000 },
  transcribiendo: { message: "⏳ Dejé de grabar. Transcribiendo...", variant: "info", duration: 10_000 },
  listo: { message: "✅ Texto enviado", variant: "success", duration: 2_000 },
  error: { message: "❌ La entrada de voz falló", variant: "error", duration: 5_000 },
};

export const VozPlugin = async ({ client }: { client: Cliente }) => {
  const carpeta = mkdtempSync(join(tmpdir(), "opencode-voz-"));
  const archivo = join(carpeta, "estado");
  // Los comandos que lanza opencode heredan esta variable, y voz.ts la lee
  process.env.OPENCODE_VOZ_ESTADO = archivo;

  let ultimo = "";
  const vigilante = watch(carpeta, () => {
    let estado = "";
    try {
      estado = readFileSync(archivo, "utf-8");
    } catch {
      return; // todavía no existe
    }
    if (estado === ultimo) return;
    ultimo = estado;
    const aviso = AVISOS[estado];
    if (aviso) client.tui.showToast({ body: aviso }).catch(() => {});
  });
  vigilante.unref();
  process.on("exit", () => rmSync(carpeta, { recursive: true, force: true }));

  return {};
};
