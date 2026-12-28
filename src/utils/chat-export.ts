import { dbService } from '../services/database.service';
import type { Conversation, Message, MessagePart, ToolCall } from '../types/interfaces';
import { getMessageAttachments, getMessageParts } from './message-parts';
import { chartAttachmentToCsv } from './chart-stats';
import { formatUnifiedDiff } from './diff';
import { formatBytes } from './utils';

function makeFence(content: string, info = ''): string {
  const matches = content.match(/`{3,}/g);
  const longest = matches ? Math.max(...matches.map(m => m.length)) : 2;
  const fence = '`'.repeat(Math.max(3, longest + 1));
  const body = content.endsWith('\n') ? content : `${content}\n`;
  return `${fence}${info}\n${body}${fence}`;
}

function formatIsoTimestamp(timestamp?: number): string {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return '';
  try {
    return new Date(timestamp).toISOString();
  } catch {
    return '';
  }
}

export function buildExportFileName(conversationName: string, now = new Date()): string {
  const slug = String(conversationName || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${slug || 'localmind-chat'}-${yyyy}-${mm}-${dd}.md`;
}

function formatToolCallPart(call: ToolCall): string {
  const name = call.function?.name || 'unknown_tool';
  const args = call.function?.arguments ?? {};

  if (name === 'execute_code') {
    const lang = String(args.language || 'text').trim().toLowerCase();
    const code = String(args.code || '');
    const files = Array.isArray(args.files) && args.files.length > 0 ? `\n- **Mounted files:** ${args.files.join(', ')}` : '';
    return `#### Tool Call: \`execute_code\` (${lang})${files}\n\n${makeFence(code, lang)}`;
  }

  if (name === 'install_code_module') {
    const lang = String(args.language || '');
    const pkg = String(args.package || '');
    return `#### Tool Call: \`install_code_module\`\n\n- **Ecosystem:** \`${lang}\`\n- **Package:** \`${pkg}\``;
  }

  return `#### Tool Call: \`${name}\`\n\n${makeFence(JSON.stringify(args, null, 2), 'json')}`;
}

function formatToolMessage(message: Message): string {
  const name = message.name || 'tool';
  const ts = formatIsoTimestamp(message.timestamp);
  const heading = `### Tool Result: \`${name}\`${ts ? ` · ${ts}` : ''}`;

  let parsed: any = null;
  try {
    parsed = JSON.parse(message.content);
  } catch {
    parsed = null;
  }

  if (name === 'execute_code' && parsed && typeof parsed === 'object') {
    const status = parsed.denied
      ? 'Denied by user'
      : parsed.success
        ? 'Success'
        : parsed.exit_code === null
          ? 'Timed out'
          : `Failed (exit ${parsed.exit_code})`;
    const meta: string[] = [`- **Status:** ${status}`];
    if (parsed.sandbox) meta.push(`- **Sandbox:** \`${parsed.sandbox}\``);
    if (typeof parsed.duration_ms === 'number') meta.push(`- **Duration:** ${parsed.duration_ms} ms`);
    if (parsed.error) meta.push(`- **Error:** ${parsed.error}`);

    const sections: string[] = [heading, meta.join('\n')];
    if (typeof parsed.stdout === 'string' && parsed.stdout.length > 0) {
      sections.push(`**stdout:**\n\n${makeFence(parsed.stdout, 'text')}`);
    }
    if (typeof parsed.stderr === 'string' && parsed.stderr.length > 0) {
      sections.push(`**stderr:**\n\n${makeFence(parsed.stderr, 'text')}`);
    }
    return sections.join('\n\n');
  }

  if (name === 'install_code_module' && parsed && typeof parsed === 'object') {
    const status = parsed.denied ? 'Denied by user' : parsed.success ? 'Installed' : 'Failed';
    const meta = [
      `- **Status:** ${status}`,
      `- **Ecosystem:** \`${parsed.language || ''}\``,
      `- **Package:** \`${parsed.package || ''}\``,
    ];
    if (parsed.error) meta.push(`- **Error:** ${parsed.error}`);
    const sections = [heading, meta.join('\n')];
    if (typeof parsed.stdout === 'string' && parsed.stdout.trim()) {
      sections.push(`**stdout:**\n\n${makeFence(parsed.stdout, 'text')}`);
    }
    if (typeof parsed.stderr === 'string' && parsed.stderr.trim()) {
      sections.push(`**stderr:**\n\n${makeFence(parsed.stderr, 'text')}`);
    }
    return sections.join('\n\n');
  }

  if (parsed !== null) {
    return `${heading}\n\n${makeFence(JSON.stringify(parsed, null, 2), 'json')}`;
  }

  return `${heading}\n\n${makeFence(String(message.content || ''), 'text')}`;
}

function formatAssistantPart(part: MessagePart): string {
  switch (part.type) {
    case 'thinking':
      return `<details>\n<summary>Thinking</summary>\n\n${part.content.trim()}\n\n</details>`;
    case 'text':
      return part.content.trim();
    case 'tool_call':
      return formatToolCallPart(part.call);
    case 'map': {
      const places = Array.isArray(part.mapData?.places) ? part.mapData.places : [];
      const summary = places.map((p: any) => `- ${p.name || 'Place'}`).join('\n');
      return `#### Map Results (${places.length})\n\n${summary || '_No places_'}`;
    }
  }
}

export function formatConversationAsMarkdown(
  conversation: Pick<Conversation, 'id' | 'name' | 'createdAt' | 'updatedAt' | 'projectId'>,
  messages: Message[],
  options?: { projectName?: string; exportedAt?: Date },
): string {
  const exportedAt = options?.exportedAt ?? new Date();
  const title = (conversation.name || 'Untitled Chat').trim();

  const headerLines = [
    `# ${title}`,
    '',
    `- **Exported:** ${exportedAt.toISOString()}`,
    `- **Created:** ${formatIsoTimestamp(conversation.createdAt) || 'Unknown'}`,
    `- **Updated:** ${formatIsoTimestamp(conversation.updatedAt) || 'Unknown'}`,
    `- **Conversation ID:** \`${conversation.id}\``,
  ];
  if (options?.projectName) {
    headerLines.push(`- **Project:** ${options.projectName}`);
  }
  headerLines.push(`- **Messages:** ${messages.length}`);

  const blocks: string[] = [headerLines.join('\n')];

  for (const message of messages) {
    if (message.isCompactionSummary && message.compaction) {
      const ts = formatIsoTimestamp(message.timestamp);
      blocks.push(
        `## Compaction Summary (${message.compaction.trigger}, \`${message.compaction.model}\`)${ts ? ` · ${ts}` : ''}\n\n${message.content.trim()}`,
      );
      continue;
    }

    if (message.role === 'tool') {
      blocks.push(formatToolMessage(message));
      continue;
    }

    if (message.role === 'system') {
      const ts = formatIsoTimestamp(message.timestamp);
      blocks.push(`## System${ts ? ` · ${ts}` : ''}\n\n${message.content.trim()}`);
      continue;
    }

    if (message.role === 'user') {
      const ts = formatIsoTimestamp(message.timestamp);
      const sections: string[] = [`## User${ts ? ` · ${ts}` : ''}`];
      if (message.attachedFiles?.length) {
        const fileList = message.attachedFiles.map(f => `\`${f.name}\` (${formatBytes(f.size)})`).join(', ');
        sections.push(`- **Attachments:** ${fileList}`);
      }
      if (message.images?.length && !message.attachedFiles?.some(f => f.type?.startsWith('image/'))) {
        sections.push(`- **Images attached:** ${message.images.length}`);
      }
      if (message.content.trim()) {
        sections.push(message.content.trim());
      }
      blocks.push(sections.join('\n\n'));
      continue;
    }

    // Assistant message
    const ts = formatIsoTimestamp(message.timestamp);
    const modelLabel = message.generationStats?.model || message.modelUsed?.model || '';
    const heading = `## Assistant${modelLabel ? ` (\`${modelLabel}\`)` : ''}${ts ? ` · ${ts}` : ''}`;
    const sections: string[] = [heading];

    const parts = getMessageParts(message);
    for (const part of parts) {
      const formatted = formatAssistantPart(part);
      if (formatted) sections.push(formatted);
    }

    const attachments = getMessageAttachments(message);
    if (attachments.length > 0) {
      const attLines = attachments.map(att => {
        if (att.type === 'generated-image') {
          if (att.compression) {
            return `- Compressed image: \`${att.name}\` (${att.compression.format.toUpperCase()}, ${formatBytes(att.compression.originalBytes)} → ${formatBytes(att.compression.compressedBytes)})`;
          }
          return `- Generated image: \`${att.name}\`${att.prompt ? ` (prompt: "${att.prompt}")` : ''}`;
        }
        if (att.type === 'diagram') {
          return `- Diagram: **${att.title}**\n\n${makeFence(att.mermaidCode, 'mermaid')}`;
        }
        if (att.type === 'chart') {
          const csv = chartAttachmentToCsv(att);
          const parts = [`- Chart (${att.chartType}): **${att.title}**${att.subtitle ? ` — ${att.subtitle}` : ''}`];
          if (csv) {
            parts.push(makeFence(csv, 'csv'));
          }
          return parts.join('\n\n');
        }
        if (att.type === 'math-plot') {
          const exprLines = att.expressions.map(e => {
            const extras: string[] = [];
            if (e.derivative) extras.push(`f'(x) = ${e.derivative}`);
            if (e.partialX) extras.push(`∂z/∂x = ${e.partialX}`);
            if (e.partialY) extras.push(`∂z/∂y = ${e.partialY}`);
            return `  - \`${e.label}\`${extras.length ? ` (${extras.join(', ')})` : ''}`;
          });
          return `- Math Plot (${att.plotType}): **${att.title}**${att.subtitle ? ` — ${att.subtitle}` : ''}\n${exprLines.join('\n')}`;
        }
        if (att.type === 'diff') {
          const patch = formatUnifiedDiff(att.before, att.after, {
            beforeLabel: att.beforeLabel,
            afterLabel: att.afterLabel,
          });
          return `- Diff: **${att.title}** (\`${att.beforeLabel}\` → \`${att.afterLabel}\`, +${att.additions} / -${att.deletions})\n\n${makeFence(patch.trimEnd(), 'diff')}`;
        }
        if (att.type === 'widget') {
          const widgetSections: string[] = [
            `- Interactive widget: **${att.title}**${att.subtitle ? ` — ${att.subtitle}` : ''}`,
          ];
          const effectiveState = att.state ?? att.initialState;
          if (effectiveState && Object.keys(effectiveState).length > 0) {
            try {
              widgetSections.push(`  - State: \`${JSON.stringify(effectiveState)}\``);
            } catch {
              // Ignore non-serializable state
            }
          }
          if (att.html?.trim()) {
            widgetSections.push(makeFence(att.html.trim(), 'html'));
          }
          if (att.css?.trim()) {
            widgetSections.push(makeFence(att.css.trim(), 'css'));
          }
          if (att.js?.trim()) {
            widgetSections.push(makeFence(att.js.trim(), 'javascript'));
          }
          return widgetSections.join('\n\n');
        }
        if (att.type === 'map') {
          const places = Array.isArray(att.mapData?.places) ? att.mapData.places : [];
          const summary = places.map((p: any) => `  - ${p.name || 'Place'}`).join('\n');
          const titlePart = att.mapData?.title ? `: **${att.mapData.title}**` : ' Results';
          return `- Map${titlePart} (${places.length})${summary ? `\n${summary}` : ''}`;
        }
        if (att.type === 'model-3d') {
          const dims = att.dimensionsMm ? ` (${att.dimensionsMm.x} × ${att.dimensionsMm.y} × ${att.dimensionsMm.z} mm)` : '';
          return `- 3D model: \`${att.name}\`${dims}`;
        }
        if (att.type === 'model-3d-search') {
          const items = att.results.map(r => `  - [${r.title}](${r.pageUrl}) by ${r.author} (${r.source})`).join('\n');
          return `- 3D model search: **${att.query}** (${att.results.length})${items ? `\n${items}` : ''}`;
        }
        return `- PDF attachment: \`${att.name}\``;
      });
      sections.push(`#### Attachments\n\n${attLines.join('\n')}`);
    }

    if (message.generationStats) {
      const stats = message.generationStats;
      const statParts: string[] = [];
      if (typeof stats.totalTokens === 'number') statParts.push(`${stats.totalTokens} tokens`);
      if (typeof stats.totalDurationSeconds === 'number') statParts.push(`${stats.totalDurationSeconds.toFixed(1)}s`);
      if (typeof stats.speedTokensPerSecond === 'number') statParts.push(`${stats.speedTokensPerSecond.toFixed(1)} tok/s`);
      if (statParts.length > 0) {
        sections.push(`_Stats: ${statParts.join(' · ')}_`);
      }
    }

    blocks.push(sections.join('\n\n'));
  }

  return `${blocks.join('\n\n---\n\n')}\n`;
}

export async function exportConversationToMarkdownFile(
  conversation: Conversation,
  options?: { projectName?: string; fallbackMessages?: Message[] },
): Promise<string> {
  let messages = await dbService.getMessagesForConversation(conversation.id);
  if (messages.length === 0 && options?.fallbackMessages?.length) {
    messages = options.fallbackMessages;
  }

  const markdown = formatConversationAsMarkdown(conversation, messages, {
    projectName: options?.projectName,
  });
  const fileName = buildExportFileName(conversation.name);

  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  return fileName;
}
