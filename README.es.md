<p align="center">
  <a href="README.md"><img src="docs/flags/gb.svg" height="20" alt="English"> English</a> ·
  <a href="README.de.md"><img src="docs/flags/de.svg" height="20" alt="Deutsch"> Deutsch</a> ·
  <a href="README.fr.md"><img src="docs/flags/fr.svg" height="20" alt="Français"> Français</a> ·
  <a href="README.es.md"><img src="docs/flags/es.svg" height="20" alt="Español"> Español</a>
</p>

# ADHD Tools Hub

Un planificador del día para personas con TDAH que muestra **una sola cosa a la vez**. Funciona en el navegador o como aplicación nativa: tus datos se quedan en tu dispositivo, salvo que *tú* actives una sincronización. Sin conexión y sin cuenta.

### 🚀 Empezar (Elige tu plataforma)

| 🌐 App Web (Instantáneo) | 🪟 Windows Escritorio | 🍎 macOS Escritorio | 📱 Móvil Android  📱 iPhone / iPad |
| :---: | :---: | :---: | :---:  :---: |
| [**▶ Abrir la aplicación**](https://jobellet.github.io/ADHDtools/) | [**⬇ Descargar (.exe)**](https://github.com/jobellet/ADHDtools/releases/latest/download/ADHD-Tools-Setup.exe) | [**⬇ Descargar (.dmg)**](https://github.com/jobellet/ADHDtools/releases/latest/download/ADHD-Tools.dmg) | [**⬇ Descargar (.apk)**](https://github.com/jobellet/ADHDtools/releases/latest/download/ADHD-Tools.apk)  [**⬇ Descargar (.ipa)**](https://github.com/jobellet/ADHDtools/releases/latest/download/ADHD-Tools.ipa) |
| *Sin instalación* | *Bandeja de sistema y avisos* | *Barra de menús y temporizador* | *Alarmas incluso con pantalla apagada*  *Alarmas con pantalla apagada — sideload gratis* |
| Clic y planifica | Ejecuta el instalador | Arrastra a Aplicaciones | Toca e instala  Descarga e instala con SideStore (Apple ID gratis) |

> **Todas las versiones son 100 % gratuitas y de código abierto.** Tus datos permanecen completamente sin conexión en tu dispositivo, con sincronización privada opcional con Google Drive / Calendario.

## La idea: la menor carga mental posible

En cada momento solo haces una de estas tres cosas:

1. **Hacer** la tarea de la pantalla. La aplicación se abre en la vista **Ahora**: la tarea, el paso de rutina o el evento actual, con una gran cuenta atrás y 2 o 3 botones (*Hecho*, *Enfoque*, *Ahora no*).
2. **Descansar** y ver lo que viene. En un hueco corto, la vista *Ahora* muestra una cuenta atrás hasta lo siguiente.
3. **Planificar** con antelación. Cuando no hay nada previsto, la aplicación abre el **planificador del día**. Ahí colocas tareas y divides las tareas grandes con fecha límite en pasos pequeños.

Las rutinas (mañana, noche o las que crees) **reservan su tiempo** en el día, con un margen (+10 % por defecto). No se puede programar nada más a la misma hora: una tarea añadida en un hueco ocupado pasa al siguiente hueco libre, y la aplicación te dice por qué.

➡️ **¿Eres nuevo? Lee la [guía de uso](docs/using-the-app.md)** (en inglés).

## Ejemplo rápido

Añadir una tarea funciona sin conexión y sin IA:

```text
Entrada:   Call mom tomorrow at 5pm for 20 min !7
Resultado: Call mom — mañana a las 17:00 · 20 min · importancia 7 · hora fija
```

Si las 17:00 ya están ocupadas (por ejemplo, por tu rutina de la noche), la tarea pasa al siguiente hueco libre. Nota: sin IA, el análisis del texto solo entiende frases en inglés. Con un [proveedor de IA](docs/ai-providers.md) también puedes escribir en español.

## 🧰 Funciones

**Lo principal**

*   **Vista «Ahora» (por defecto):** la tarea, el paso de rutina o el evento actual con cuenta atrás, y lo que viene después.
*   **Planificador del día:** todo el día en una línea de tiempo: rutinas, tareas con hora fija, tareas colocadas por la aplicación, eventos del calendario. El panel *Planificar* muestra fechas límite y tareas grandes para dividir, y borra las tareas atrasadas una a una o todas a la vez (con Deshacer).
*   **Rutinas:** pasos con tiempo, uno a uno. Cada rutina reserva su tiempo (pasos + margen); no se pueden guardar rutinas que se solapan.
*   **Captura rápida (Añadir):** escribe o dicta una tarea con tus palabras. Funciona sin conexión; mejor con [IA](docs/ai-providers.md) si la configuras.
*   **Planificador único:** un solo plan para tareas, rutinas y eventos, ordenado por importancia × urgencia, sin reservas dobles.
*   **Alarmas que tú controlas:** para cada tarea, evento o rutina: minutos antes, al empezar, al terminar o nunca, con horas de silencio por la noche. Tu asistente de IA también puede configurarlas.

**Otras herramientas**

*   **Dividir tareas:** partir una tarea grande en pasos pequeños (a mano o con IA).
*   **Modo enfoque** y **temporizador Pomodoro:** temporizadores a pantalla completa para trabajar concentrado.
*   **Calendario:** sincronización privada con [Google Calendar](docs/google-calendar-sync.md), o importación de un archivo / enlace `.ics`.
*   **Hábitos** y **recompensas:** rachas, puntos por tareas terminadas, recompensas que eliges tú.
*   **Varios usuarios** en un dispositivo y **4 idiomas** (English, Deutsch, Français, Español).

**Se adapta a tu configuración**

La aplicación solo muestra las opciones que usas. Por ejemplo, la importación `.ics` se oculta en cuanto Google Calendar está conectado, y los botones de IA se ocultan sin proveedor de IA. *Ajustes → Más ajustes → Pantalla y rutinas → Mostrar todas las opciones* vuelve a mostrarlo todo.

## 🖥️ Aplicación de escritorio (opcional)

Una aplicación nativa añade notificaciones del sistema cuando termina un temporizador, un temporizador en la barra de menús, una pantalla que sigue encendida durante Focus/Rutina, un mini reproductor flotante y una copia de tus datos en disco. Todo lo demás funciona igual que en el navegador. Se compila en tu propio ordenador (unos 5 minutos la primera vez).

**macOS (Apple silicon o Intel):**

1. Instala las herramientas una sola vez: [Node.js](https://nodejs.org) y, en la Terminal:
   ```bash
   xcode-select --install
   curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
   . "$HOME/.cargo/env"
   ```
2. Descarga la aplicación y compílala:
   ```bash
   git clone https://github.com/jobellet/ADHDtools.git
   cd ADHDtools
   npm ci
   npm run desktop:install
   ```
3. **ADHD Tools** ya está en tu carpeta *Aplicaciones* y se abre sola. Haz doble clic desde Launchpad o Finder. Para mantenerla en el Dock: clic derecho en su icono → *Opciones* → *Mantener en el Dock*. Permite las notificaciones cuando macOS lo pida.
4. **Entrada de voz (micrófono) en macOS:** la primera vez que pulses el botón del micrófono, macOS pedirá permiso para usar el **Micrófono** y el **Reconocimiento de voz**. Si el micrófono no responde, abre **Ajustes del Sistema → Privacidad y seguridad** y comprueba que **ADHD Tools** esté activado tanto en **Micrófono** como en **Reconocimiento de voz** (desactívalo y vuélvelo a activar si es necesario tras actualizar). El idioma esperado sigue el elegido en el menú de idiomas de la app (y la IA detecta automáticamente el idioma hablado).

**Actualizar o reinstalar:** no hace falta desinstalar manualmente (tus tareas y claves se conservan). Ejecuta `git pull && npm ci && npm run desktop:install`: el instalador cierra la versión en ejecución, reemplaza `/Applications/ADHD Tools.app` y abre la versión nueva.

**Probar sin instalar:** `npm run desktop` abre la aplicación en una ventana, con tus archivos fuente locales.

En Windows y Linux, instala [los requisitos de Tauri](https://tauri.app/start/prerequisites/) y ejecuta `npm ci && npm run desktop:build`; la aplicación queda en `src-tauri/target/release/bundle/`.

## 📱 Aplicación Android (opcional, gratis, sin Play Store)

La aplicación Android suena como un despertador cuando una tarea, rutina o evento empieza o termina, **incluso con la pantalla apagada o la aplicación cerrada**. Muestra el temporizador en curso en las notificaciones y mantiene tu sesión de Google. La creas en tu ordenador y la copias a tu teléfono:

```bash
npm ci
npm run android:build
```

La aplicación queda en `dist-android/ADHD-Tools.apk`. Preparación, instalación en el teléfono y actualizaciones: [guía de Android](docs/android.md) (en inglés).

La app de iPhone/iPad suena como una alarma cuando una tarea, un paso de rutina o un evento empieza o termina, **incluso con la pantalla apagada o la app cerrada**, y mantiene tu sesión de Google: descarga [**ADHD-Tools.ipa**](https://github.com/jobellet/ADHDtools/releases/latest/download/ADHD-Tools.ipa) e instálala con SideStore, AltStore o Sideloadly (Apple ID gratis, sin Mac) — se re-firma sola cada 7 días, como mucho un toque en **Actualizar todo**. Guía: [docs/ios.md](docs/ios.md) (en inglés). En un Mac: `npm ci && npm run ios:build` genera `dist-ios/ADHD-Tools.ipa`.

## 🤖 Habla con tu asistente de IA sobre tu día (MCP)

Pide a tu asistente de IA (Mistral, Claude o cualquier app compatible con MCP) que *«divida mi declaración de impuestos en pasos pequeños»* o *«busque una hora para hacer deporte mañana»*. Los cambios aparecen en la app. Tu propio Google Drive es el almacenamiento: ningún servidor nuestro, sin ngrok, sin Tailscale.

**Configuración (unos 10 minutos):**

1. En la app, conecta Google y toca **Más → Acerca de → Sync Across Devices → Back up now**. Deja la sincronización automática activada.
2. En [Google Auth Platform → Clients](https://console.cloud.google.com/auth/clients), en el **mismo proyecto** que el Client ID de la app: **+ Create client → Desktop app**. Copia el ID y el secreto. En **Audience → Test users**, comprueba que tu correo está ahí. (Publicar la app es opcional: ver la guía.)
3. En tu ordenador (Node 18+): `git clone https://github.com/jobellet/ADHDtools.git` y, en esa carpeta:
   `npm run mcp:auth -- --client-id "DESKTOP_CLIENT_ID" --client-secret "CLIENT_SECRET"`
4. Añade el servidor en los ajustes MCP de tu app de IA: comando `node`, argumento `/ruta/completa/ADHDtools/mcp/server.js`.
   Para Le Chat en la web, ejecuta `node mcp/server.js http` en un pequeño hosting (ver la guía).
   Luego ejecuta `git pull` y `npm run mcp:check`: lo prueba todo y da la solución de cada problema.
5. Pregunta: *«Dame un resumen de mi día.»* Deja la app abierta: aplica los cambios en unos 2 minutos.

**¿Atascado en un paso?** Cada paso de la guía enlaza con la solución del mensaje que ves: [**Fixing problems**](docs/mcp-troubleshooting.md) (por ejemplo [«Publish app» está en gris](docs/mcp-troubleshooting.md#publish-greyed-out)).

Guía completa (en inglés), configuración de Mistral Vibe y Le Chat, y solución de problemas: [**docs/mcp.md**](docs/mcp.md).

## 📚 Guías

Las guías detalladas están en inglés:

| Guía | Contenido |
| --- | --- |
| [**Guía de uso (User guide)**](docs/using-the-app.md) | Ahora, Plan, Añadir, rutinas, ajustes. Empieza aquí. |
| [**Google Calendar**](docs/google-calendar-sync.md) | Sincronización privada OAuth (recomendada, sin enlace público), importación `.ics` o enlace ICS público. |
| [**Datos en varios dispositivos**](docs/sync-across-devices.md) | Copia en Google Drive, exportar/importar archivo, correo, con fusión segura. |
| [**IA (opcional)**](docs/ai-providers.md) | Tu propio proveedor: OpenAI, Gemini, Claude, Mistral, Groq, OpenRouter o un modelo local. Todo funciona también sin IA. |
| [**Asistente de IA con MCP**](docs/mcp.md) | Mistral, Claude u otra app MCP lee tu día, añade tareas y las divide, a través de tu Google Drive. |
| [**Modelo de datos y planificador**](docs/task-model.md) | El objeto Task, TaskStore, la reserva de rutinas, cómo se construye el día. |
| [**Visión y estado**](docs/vision-roadmap.md) | Hacia dónde va el proyecto y qué funciona ya. |
| [**Casos de prueba**](docs/testing.md) | Escenarios para comprobar la aplicación tras cambios. |
| [**Contribuir**](docs/contributing.md) · [**AGENTS.md**](AGENTS.md) | Ejecutar la aplicación en local, ejecutar las pruebas, enviar cambios. `AGENTS.md` es la guía para agentes de IA de código (y personas): mapa del código, vocabulario común, reglas. |

## 🔒 Privacidad

Todos los datos se guardan en tu navegador. No se envía nada a ningún servidor, salvo que actives una integración: la sincronización con Google va directamente de tu navegador a Google, y las peticiones de IA van directamente al proveedor elegido. No hay servidor intermedio.

## 💬 Comentarios

Sugerencias e informes de errores son bienvenidos: abre un issue.

## Licencia

Licencia MIT. Consulta el archivo [LICENSE](LICENSE).
