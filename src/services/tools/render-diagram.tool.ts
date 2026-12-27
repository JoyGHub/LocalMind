import { validateDiagram } from '../diagram.service';
import { ToolDefinition } from './tool.interface';

interface RenderDiagramArgs {
  title: string;
  mermaid_code: string;
}

export const renderDiagramTool: ToolDefinition = {
  name: 'render_diagram',
  description:
    'Render an architecture, flowchart, sequence, class, state, or other system diagram in the chat. ' +
    'Provide valid Mermaid syntax; do not return Mermaid code fences as a substitute for using this tool.',
  parameters: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        description: 'A short descriptive title for the diagram.',
      },
      mermaid_code: {
        type: 'string',
        description: 'The complete diagram definition in Mermaid syntax, without Markdown code fences.',
      },
    },
    required: ['title', 'mermaid_code'],
  },
  execute: async (args: RenderDiagramArgs) => {
    const title = typeof args.title === 'string' ? args.title.trim() : '';
    const mermaidCode = typeof args.mermaid_code === 'string' ? args.mermaid_code.trim() : '';
    if (!title) return { error: 'A diagram title is required.' };
    if (!mermaidCode) return { error: 'Mermaid diagram code is required.' };

    try {
      await validateDiagram(mermaidCode);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { error: `Invalid Mermaid diagram: ${message}` };
    }

    return {
      message: `Rendered diagram: ${title}. The diagram card will be displayed above your reply in the chat UI — do not repeat the Mermaid code.`,
      attachment: {
        type: 'diagram',
        title,
        mermaidCode,
      },
    };
  },
};
