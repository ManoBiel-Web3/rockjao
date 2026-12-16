# RockJão 🎸

**RockJão** é um treinador de guitarra 3D open-source estilo Rocksmith que roda direto no navegador utilizando o **microfone do PC** (ou uma interface de áudio USB).

## Recursos Principais

- **Pista 3D estilo Rocksmith:** 6 cordas coloridas, 24 casas, câmera dinâmica acompanhando a região ativa (Anchor Zone de 4 casas), inversão de cordas e **Mini-Tab** horizontal sincronizada.
- **Captura por Microfone + DSP em Tempo Real:**
  - `AudioWorklet` dedicado com algoritmo **YIN** (60–1400 Hz) para riffs, solos e bends sem erro de oitava nas cordas graves.
  - Detecção polifônica de acordes via **FFT 8192 + perfil harmônico** com modos para **Microfone Limpo/Acústico**, **Microfone com Distorção** e **Interface Direta**.
  - Assistente de medição de ruído ambiente de 2 segundos para calibrar o **Noise Gate** e calibrador interativo de latência.
- **Importação de Tablaturas:**
  - **ASCII Tabs** (Cifra Club / Ultimate Guitar) coladas direto no navegador.
  - **Guitar Pro** (`.gp3`, `.gp4`, `.gp5`, `.gpx`, `.gp`) e **MusicXML** (`.xml`, `.musicxml`, `.mxl`) com seletor de faixas.
  - **MIDI** (`.mid`) com otimizador Viterbi para mapear notas no braço da guitarra de forma ergonômica.
- **Editor de Tablatura Integrado:** monte ou edite tablaturas direto na grade de 6 cordas, ouça a prévia sintetizada e toque na pista 3D em 1 clique.
- **Riff Repeater & Wait Mode:** controle de velocidade (`25%` a `100%`), loop entre compassos A–B, modo que aguarda você acertar a nota/acorde para avançar e aceleração automática.
- **Áudio Guia + Backing Track:** síntese de guitarra **Karplus-Strong**, metrônomo com contagem regressiva e sincronização com arquivos **MP3/WAV** preservando a afinação (`preservesPitch`).
- **Afinador Cromático:** agulha sub-Hz, 7 afinações prontas (`E Standard`, `Drop D`, `Eb`, `D Standard`, `Drop C`, `Open G`, `DADGAD`) e tons de referência.

## Como Rodar Localmente

> Navegadores exigem `http://localhost` ou `https://` para liberar o microfone (`getUserMedia`) e `AudioWorklet`.

```bash
npm install
npm run dev
```

Abra `http://localhost:5173` no navegador, clique em **Calibrar Áudio** para autorizar e ajustar o microfone, confira a afinação em **Afinador** e comece a tocar!

> **Dica:** Ao ativar o **Áudio Guia** ou **Backing Track**, use **fones de ouvido** para o microfone captar apenas a sua guitarra.

## Build & Publicação no GitHub Pages

```bash
npm test
npm run build
```

O workflow [`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml) faz o build automático e publica a pasta `dist/` no GitHub Pages a cada push na branch `main` (basta ativar **Settings → Pages → Source: GitHub Actions** no repositório).
