import { describe, expect, it } from '@jest/globals';
import {
  extractFileNameFromMarkdownContext,
  extractFileNameFromTopComment,
  inferFileNameFromCodeSymbols,
  parseCodeFenceInfo,
  resolveCodeFileName,
  sanitizeCodeFileName,
} from './code-filename';

describe('code-filename utilities', () => {
  describe('sanitizeCodeFileName', () => {
    it('extracts basenames and strips surrounding markdown wrappers', () => {
      expect(sanitizeCodeFileName('src/services/UserService.cs')).toBe('UserService.cs');
      expect(sanitizeCodeFileName('C:\\app\\Program.cs')).toBe('Program.cs');
      expect(sanitizeCodeFileName('`config.yaml`')).toBe('config.yaml');
      expect(sanitizeCodeFileName('"index.html"')).toBe('index.html');
      expect(sanitizeCodeFileName('Dockerfile')).toBe('Dockerfile');
      expect(sanitizeCodeFileName('.gitignore')).toBe('.gitignore');
    });

    it('rejects path traversal, URLs, numeric versions, forbidden chars, and Windows reserved names', () => {
      expect(sanitizeCodeFileName('../../')).toBeNull();
      expect(sanitizeCodeFileName('..')).toBeNull();
      expect(sanitizeCodeFileName('https://example.com/app.js')).toBeNull();
      expect(sanitizeCodeFileName('v1.2')).toBeNull();
      expect(sanitizeCodeFileName('3.14')).toBeNull();
      expect(sanitizeCodeFileName('onclick="alert(1)"')).toBeNull();
      expect(sanitizeCodeFileName('<script>.js')).toBeNull();
      expect(sanitizeCodeFileName('CON.cs')).toBeNull();
      expect(sanitizeCodeFileName('nul.txt')).toBeNull();
      expect(sanitizeCodeFileName('COM1.py')).toBeNull();
      expect(sanitizeCodeFileName('src/folder/')).toBeNull();
    });
  });

  describe('parseCodeFenceInfo', () => {
    it('parses bare filenames, key-value attributes, colon syntax, and special files', () => {
      expect(parseCodeFenceInfo('cs Program.cs')).toEqual({ lang: 'cs', explicitFileName: 'Program.cs' });
      expect(parseCodeFenceInfo('csharp title="src/UserService.cs"')).toEqual({ lang: 'csharp', explicitFileName: 'UserService.cs' });
      expect(parseCodeFenceInfo('ts:src/utils/date.ts')).toEqual({ lang: 'ts', explicitFileName: 'date.ts' });
      expect(parseCodeFenceInfo('python filename=scraper.py')).toEqual({ lang: 'python', explicitFileName: 'scraper.py' });
      expect(parseCodeFenceInfo('Dockerfile')).toEqual({ lang: 'dockerfile', explicitFileName: 'Dockerfile' });
      expect(parseCodeFenceInfo('c#')).toEqual({ lang: 'csharp', explicitFileName: null });
    });

    it('rejects HTML injection payloads in fence info strings', () => {
      expect(parseCodeFenceInfo('python" onclick="alert(1)"><img src=x onerror=alert(2)>')).toEqual({
        lang: '',
        explicitFileName: null,
      });
    });
  });

  describe('extractFileNameFromMarkdownContext', () => {
    it('extracts compatible filenames from headings and paragraphs and prefers the last match', () => {
      expect(extractFileNameFromMarkdownContext('### UserService.cs', 'cs')).toBe('UserService.cs');
      expect(extractFileNameFromMarkdownContext('Update `Old.cs` and create `src/NewService.cs`:', 'csharp')).toBe('NewService.cs');
      expect(extractFileNameFromMarkdownContext('Save this as **scraper.py**:', 'python')).toBe('scraper.py');
      expect(extractFileNameFromMarkdownContext('Here is `MyApp.csproj`:', 'xml')).toBe('MyApp.csproj');
    });

    it('ignores incompatible extensions and URLs', () => {
      expect(extractFileNameFromMarkdownContext('Unlike `index.html`, here is the C# helper:', 'cs')).toBeNull();
      expect(extractFileNameFromMarkdownContext('See https://example.com/app.py for docs:', 'python')).toBeNull();
    });
  });

  describe('extractFileNameFromTopComment', () => {
    it('extracts filenames from single-file-hint top comments while skipping shebangs', () => {
      expect(extractFileNameFromTopComment('// src/OrderService.cs\npublic class OrderService {}', 'cs')).toBe('OrderService.cs');
      expect(extractFileNameFromTopComment('#!/usr/bin/env python3\n# File: scraper.py\nimport sys', 'python')).toBe('scraper.py');
      expect(extractFileNameFromTopComment('/* styles.css */\nbody { margin: 0; }', 'css')).toBe('styles.css');
      expect(extractFileNameFromTopComment('<!-- index.html -->\n<!doctype html>', 'html')).toBe('index.html');
    });

    it('ignores prose comments that mention a filename', () => {
      expect(extractFileNameFromTopComment('// Make sure config.json exists before running\nconsole.log(1);', 'js')).toBeNull();
    });
  });

  describe('inferFileNameFromCodeSymbols', () => {
    it('infers idiomatic names across major languages', () => {
      expect(inferFileNameFromCodeSymbols('public sealed class OrderProcessor {\n}', 'cs')).toBe('OrderProcessor.cs');
      expect(inferFileNameFromCodeSymbols('Console.WriteLine("Hello");', 'cs')).toBe('Program.cs');
      expect(inferFileNameFromCodeSymbols('public record CustomerDto(String name) {}', 'java')).toBe('CustomerDto.java');
      expect(inferFileNameFromCodeSymbols('export default function UserCard() { return null; }', 'tsx')).toBe('UserCard.tsx');
      expect(inferFileNameFromCodeSymbols('class DataLoader:\n    pass', 'python')).toBe('data_loader.py');
      expect(inferFileNameFromCodeSymbols('if __name__ == "__main__":\n    print(1)', 'python')).toBe('main.py');
      expect(inferFileNameFromCodeSymbols('package main\nfunc main() {}', 'go')).toBe('main.go');
      expect(inferFileNameFromCodeSymbols('fn main() {\n    println!("hi");\n}', 'rust')).toBe('main.rs');
      expect(inferFileNameFromCodeSymbols('CREATE TABLE IF NOT EXISTS users (id INT);', 'sql')).toBe('users.sql');
      expect(inferFileNameFromCodeSymbols('{\n  "name": "app",\n  "dependencies": {}\n}', 'json')).toBe('package.json');
      expect(inferFileNameFromCodeSymbols('services:\n  web:\n    image: nginx', 'yaml')).toBe('docker-compose.yml');
      expect(inferFileNameFromCodeSymbols('FROM node:22-alpine', 'dockerfile')).toBe('Dockerfile');
    });
  });

  describe('resolveCodeFileName waterfall', () => {
    it('marks fence, preceding markdown, and top-comment names as explicit, and symbol/fallback names as non-explicit', () => {
      expect(
        resolveCodeFileName({
          rawLang: 'cs Program.cs',
          lang: 'cs',
          code: 'public class Other {}',
          precedingContext: '### Ignored.cs',
        }),
      ).toEqual({ fileName: 'Program.cs', isExplicit: true, extension: 'cs' });

      expect(
        resolveCodeFileName({
          rawLang: 'cs',
          lang: 'cs',
          code: 'public class OrderService {}',
          precedingContext: 'Create `src/CustomOrderService.cs`:',
        }),
      ).toEqual({ fileName: 'CustomOrderService.cs', isExplicit: true, extension: 'cs' });

      expect(
        resolveCodeFileName({
          rawLang: 'cs',
          lang: 'cs',
          code: '// TopHint.cs\npublic class OrderService {}',
        }),
      ).toEqual({ fileName: 'TopHint.cs', isExplicit: true, extension: 'cs' });

      expect(
        resolveCodeFileName({
          rawLang: 'cs',
          lang: 'cs',
          code: 'public class OrderService {}',
        }),
      ).toEqual({ fileName: 'OrderService.cs', isExplicit: false, extension: 'cs' });

      expect(
        resolveCodeFileName({
          rawLang: 'cs',
          lang: 'cs',
          code: 'var x = 1 + 2;',
        }),
      ).toEqual({ fileName: 'snippet.cs', isExplicit: false, extension: 'cs' });
    });
  });
});
