# Changelog

## Sin publicar

### Nuevo: tu equipo de trabajo en Claude Code (`/team`)

- **Skill `/team`** (`templates/team/skill/`): pasa un pedido por tu workflow (brief → diseño → desarrollo → pruebas → revisión). Cada fase la hace el subagente del rol asignado. Los roles se pasan el trabajo por archivos en `.team/<fecha>-<tarea>/` y la ejecución se detiene a pedir aprobación en las fases con gate. `/team show` dibuja el equipo.
- **Seis agentes incluidos:**
  - `architect`, `code-reviewer`, `security-reviewer` y `ux-designer`, sin herramientas de escritura;
  - `principal-dev`;
  - `qa-engineer`, que no toca código de producto.
- **`team.json`** (`.claude/team.json` o `~/.claude/team.json`): fases, roles activos o no, y agente, modelo y skills de cada rol, más fallbacks y rondas de corrección. El formato está en `templates/team/skill/team-format.md`. La validación la comparten la extensión y el webview (`src/core/team-config.ts`).
- **Pestaña Team** en el dashboard y comando *AI Skills: Open Team Builder*:
  - un tablero por fases con una tarjeta por rol;
  - guardar con confirmación y backup;
  - instalar la skill y los agentes, sin reemplazar nunca un agente existente.
- **Modo agent-team** (`"mode": "agent-team"` o `/team --live`): cada rol es un teammate de Claude Code (experimental). La pestaña muestra si `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` está activo en los settings y copia el snippet. No edita los settings de Claude Code.

### Nuevo: pestaña Commands

- **Pestaña Commands** en el dashboard y comando *AI Skills: Open Slash Commands*. Muestra todo lo que puedes escribir después de `/` en Claude Code en este workspace, con las reglas de nombres de su doc (verificadas el 2-dic-2026):
  - **tus skills** (`~/.claude/skills`, `.claude/skills`, carpetas padre y anidadas). La personal gana a la del proyecto con el mismo nombre;
  - **archivos de `.claude/commands`**. En subcarpetas se llaman `/carpeta:nombre`, y una skill con el mismo nombre gana. También se lista `~/.claude/commands`, marcado ❓ porque la doc actual no lo menciona;
  - **plugins activos**, como `/plugin:nombre`. Salen de `installed_plugins.json`, de `enabledPlugins` (local > proyecto > usuario) y del `plugin.json` de cada plugin;
  - **skills sincronizadas de claude.ai**, como `/anthropic-skills:nombre`, y `/nombre` mientras ningún otro comando use ese nombre.
- **Avisos:** marca los comandos que solo corres tú (`disable-model-invocation`), los que tapa otro comando y los nombres que Claude Code reserva (`ship`, `ship-local`, `steward`).
- **Acciones:** copiar el `/comando` y abrir su archivo. Solo se abren archivos de la lista.
- **Tarjetas:**
  - los plugins instalados, si están activos y qué settings lo decide;
  - las skills que solo usa Claude (`user-invocable: false`);
  - las skills que otros agentes cargan pero Claude Code no.
- Es de solo lectura: no ejecuta nada de los plugins ni edita settings.

### Corregido

- `npm run test:smoke`, `npm run test:e2e` y `npm run package:offline` fallaban si la ruta del proyecto tenía espacios (p. ej. `/Volumes/mac external/…`). Usaban `new URL(import.meta.url).pathname`, que deja `%20`; ahora usan `fileURLToPath`.

## 0.2.0 — 2026-10-18 (sin publicar)

### Verificación en real del MVP (Paso 0)

Probado en VS Code 1.140 y Cursor 3.25.9 (base VS Code 1.128) con `npm run test:e2e`, y contra `github.com/anthropics/skills`. Detalle en `docs/ANALISIS.md` → *Verificación en real*.

Bugs corregidos:
- `npm test` y `npm run test:smoke` no ejecutaban ningún test en Node 20: los globs de `node --test` solo existen desde Node 21. Ahora `scripts/run-tests.mjs` pasa la lista de archivos explícita.
- Los skills sincronizados desde claude.ai no aparecían. En disco están en `~/.claude/skills/synced/<org>_<cuenta>/<skill>/`, un nivel más abajo de lo que se suponía. El mismo skill sincronizado en dos cuentas se marca como informativo, no como conflicto.
- Los skills instalados desde la raíz de un repo se guardaban sin tree SHA, lo que impedía detectar actualizaciones. GitHub no lo devuelve en `/git/trees/{commit}`, así que ahora se toma de `commit.tree.sha`.
- El frontmatter convertía en número los valores formados solo por dígitos aunque se perdiera precisión (un SHA `000…` pasaba a valer `0`). Ahora solo se convierte si el número es exacto.

### Nuevo

- **Actualizaciones:**
  - El comando *Check for Updates* compara el tree SHA instalado con el de la misma subcarpeta en la ref instalada. Cuesta 2 llamadas a la API por repo+ref, y nada si el skill está fijado a un commit.
  - Se muestra "update available" en el árbol y en el dashboard.
  - *Update…* descarga la nueva versión a staging y muestra el diff de archivos (añadidos, modificados y eliminados, calculado con blob SHA sin descargar la versión instalada), los cambios locales desde la instalación y la revisión de seguridad. Desde ahí, *Compare Files…* abre el diff de cada archivo. Al confirmar, reemplaza la carpeta guardando un backup.
  - El ajuste `skillsManager.checkForUpdatesOnStartup` (desactivado por defecto) comprueba al arrancar, como mucho cada 12 h, y usa la caché el resto del tiempo.
- **Procedencia de `gh skill`:** se leen `metadata.github-repo`, `github-path`, `github-ref`, `github-tree-sha` y `github-pinned` del SKILL.md (verificado con gh 2.102.0). Esos skills también pueden comprobarse y actualizarse.
- **Copiar o mover** un skill entre carpetas (*Copy or Move to…*). Antes de escribir, muestra qué agentes lo ganan y lo pierden, los nombres que quedarían duplicados y los archivos que pierden el bit de ejecución. La entrada del lock se conserva. Un original movido va al backup. Los symlinks y los skills de solo lectura se pueden copiar, pero no mover.
- **Monorepos:**
  - carpetas padre hasta la raíz del repo: `.claude/skills` para Claude Code y `.agents/skills` para Codex;
  - carpetas anidadas: `.claude/skills` para Claude Code, con namespace propio y sin conflicto por nombre; `.cursor/skills` y `.agents/skills` para Cursor;
  - para Copilot, la raíz del repo padre si `chat.useCustomizationsInParentRepositories` está activo.

  Ajustes: `skillsManager.scanParentFolders` y `skillsManager.scanNestedFolders`.
- `npm run test:e2e`: ejecuta la extensión dentro de VS Code o Cursor reales, con un perfil temporal y un proxy local.

## 0.1.0 — 2026-10-18

Primera versión (MVP).

- Inventario de Agent Skills para Claude Code, Cursor, Codex y GitHub Copilot (global, workspace y admin).
- Matriz de visibilidad por agente, detección de duplicados, validación contra la spec de agentskills.io.
- Instalación desde GitHub con análisis, staging, inspección de seguridad, backup y rollback.
- Desinstalación segura (backup recuperable; symlinks: solo el enlace).
- Panel lateral, dashboard Webview y soporte de Workspace Trust.
