import { getActiveEffectiveTheme, type EffectiveTheme } from './theme.service';

let mermaidPromise: Promise<typeof import('mermaid').default> | undefined;
let initializedTheme: EffectiveTheme | null = null;

function getMermaidThemeVariables(theme: EffectiveTheme) {
  if (theme === 'dark') {
    return {
      darkMode: true,
      background: '#252423',
      primaryColor: '#2d2b2a',
      primaryTextColor: '#d4d0ca',
      primaryBorderColor: '#b2a1e8',
      lineColor: '#9f8cd8',
      secondaryColor: '#252423',
      secondaryTextColor: '#d4d0ca',
      secondaryBorderColor: '#4c4946',
      tertiaryColor: '#1e1d1c',
      tertiaryTextColor: '#d4d0ca',
      tertiaryBorderColor: '#3a3836',
      textColor: '#d4d0ca',
      nodeTextColor: '#d4d0ca',
      mainBkg: '#2d2b2a',
      nodeBorder: '#b2a1e8',
      clusterBkg: '#1e1d1c',
      clusterBorder: '#3a3836',
      edgeLabelBackground: '#252423',
      titleColor: '#d4d0ca',
      actorBkg: '#2d2b2a',
      actorBorder: '#b2a1e8',
      actorTextColor: '#d4d0ca',
      actorLineColor: '#4c4946',
      signalColor: '#a6a19b',
      signalTextColor: '#d4d0ca',
      labelBoxBkgColor: '#252423',
      labelBoxBorderColor: '#3a3836',
      labelTextColor: '#d4d0ca',
      noteBkgColor: '#2d2b2a',
      noteBorderColor: '#4c4946',
      noteTextColor: '#d4d0ca',
    };
  }

  return {
    darkMode: false,
    background: '#ffffff',
    primaryColor: '#f0f4fa',
    primaryTextColor: '#414141',
    primaryBorderColor: '#8c61ff',
    lineColor: '#7850dc',
    secondaryColor: '#f1ecff',
    tertiaryColor: '#ffffff',
  };
}

async function getMermaid() {
  const effectiveTheme = getActiveEffectiveTheme();
  mermaidPromise ??= import('mermaid').then(({ default: mermaid }) => mermaid);
  const mermaid = await mermaidPromise;

  if (initializedTheme !== effectiveTheme) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'base',
      themeVariables: getMermaidThemeVariables(effectiveTheme),
    });
    initializedTheme = effectiveTheme;
  }

  return mermaid;
}

export async function validateDiagram(code: string): Promise<void> {
  const mermaid = await getMermaid();
  await mermaid.parse(code);
}

export async function renderDiagram(code: string, id: string): Promise<string> {
  const mermaid = await getMermaid();
  const { svg } = await mermaid.render(id, code);
  return svg;
}
