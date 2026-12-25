import { describe, expect, it } from '@jest/globals';
import { AttachmentService } from './attachment.service';

describe('AttachmentService extension and inline handling', () => {
  const service = new AttachmentService();

  it('recognizes bare dotfiles like .env while ignoring lone dots and trailing dots', () => {
    expect(service.getFileExtension('.env')).toBe('env');
    expect(service.getFileExtension('app.env')).toBe('env');
    expect(service.getFileExtension('.')).toBe('');
    expect(service.getFileExtension('..')).toBe('');
    expect(service.getFileExtension('notes.')).toBe('');
    expect(service.isAcceptedFile({ name: '.env', type: '' })).toBe(true);
    expect(service.isAcceptedFile({ name: '.gitignore', type: '' })).toBe(false);
  });

  it('does not auto-inline .env or .ini files so inspect_file redaction stays effective', () => {
    expect(service.isSmallInlineTextFile({ name: '.env', size: 120 })).toBe(false);
    expect(service.isSmallInlineTextFile({ name: 'config.ini', size: 120 })).toBe(false);
    expect(service.isSmallInlineTextFile({ name: 'notes.txt', size: 120 })).toBe(true);
  });
});
