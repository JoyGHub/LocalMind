let mermaidPromise: Promise<typeof import('mermaid').default> | undefined;

async function getMermaid() {
  mermaidPromise ??= import('mermaid').then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'base',
      themeVariables: {
        primaryColor: '#f0f4fa',
        primaryTextColor: '#414141',
        primaryBorderColor: '#8c61ff',
        lineColor: '#7850dc',
        secondaryColor: '#f1ecff',
        tertiaryColor: '#ffffff',
      },
    });
    return mermaid;
  });

  return mermaidPromise;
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
