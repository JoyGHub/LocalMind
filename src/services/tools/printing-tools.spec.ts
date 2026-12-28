import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { settingsState } from '../settings.service';
import { attachmentService } from '../attachment.service';
import { extractServerFilePathsFromMessages } from '../../utils/conversation-files';
import {
  AVAILABLE_TOOLS,
  CLOUD_LOCAL_RESTRICTED_TOOLS,
  isToolEnabled,
} from './index';
import { isToolAlwaysLoaded } from './tool-metadata';
import { inspect3dModelTool } from './inspect-3d-model.tool';
import { imageToStlTool } from './image-to-stl.tool';
import { search3dModelsTool } from './search-3d-models.tool';

describe('3D printing tools and staging', () => {
  const originalPrintingEnabled = settingsState.printingEnabled;
  const originalBlockCloud = settingsState.blockLocalToolsOnCloud;
  const originalFetch = global.fetch;

  beforeEach(() => {
    settingsState.printingEnabled = false;
    settingsState.blockLocalToolsOnCloud = false;
  });

  afterEach(() => {
    settingsState.printingEnabled = originalPrintingEnabled;
    settingsState.blockLocalToolsOnCloud = originalBlockCloud;
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('registers all 3 printing tools gated by printingEnabled and unrestricted on cloud', () => {
    const names = ['inspect_3d_model', 'image_to_stl', 'search_3d_models'];
    for (const name of names) {
      const tool = AVAILABLE_TOOLS.find(item => item.name === name);
      expect(tool).toBeDefined();
      expect(isToolAlwaysLoaded(tool!)).toBe(name === 'search_3d_models');
      expect(CLOUD_LOCAL_RESTRICTED_TOOLS.has(name)).toBe(false);

      settingsState.printingEnabled = false;
      expect(isToolEnabled(tool!, { isCloudModel: false })).toBe(false);
      expect(isToolEnabled(tool!, { isCloudModel: true })).toBe(false);

      settingsState.printingEnabled = true;
      settingsState.blockLocalToolsOnCloud = true;
      expect(isToolEnabled(tool!, { isCloudModel: false })).toBe(true);
      expect(isToolEnabled(tool!, { isCloudModel: true })).toBe(true);
    }
  });

  it('gates 3D file extensions behind allow3dModels in attachmentService', () => {
    const stlFile = { name: 'benchy.stl', type: '' };
    const threeMfFile = { name: 'part.3mf', type: '' };
    const objFile = { name: 'statue.obj', type: '' };
    const glbFile = { name: 'scene.glb', type: '' };

    expect(attachmentService.isAcceptedFile(stlFile, { allow3dModels: false })).toBe(false);
    expect(attachmentService.isAcceptedFile(threeMfFile, { allow3dModels: false })).toBe(false);
    expect(attachmentService.isAcceptedFile(objFile, { allow3dModels: false })).toBe(false);
    expect(attachmentService.isAcceptedFile(glbFile, { allow3dModels: false })).toBe(false);

    expect(attachmentService.isAcceptedFile(stlFile, { allow3dModels: true })).toBe(true);
    expect(attachmentService.isAcceptedFile(threeMfFile, { allow3dModels: true })).toBe(true);
    expect(attachmentService.isAcceptedFile(objFile, { allow3dModels: true })).toBe(true);
    expect(attachmentService.isAcceptedFile(glbFile, { allow3dModels: true })).toBe(true);
  });

  it('collects model-3d attachment URLs for server file cleanup', () => {
    const paths = extractServerFilePathsFromMessages([
      {
        id: 'm1',
        role: 'assistant',
        content: 'Done',
        timestamp: 1,
        attachment: {
          type: 'model-3d',
          name: 'relief.stl',
          url: 'http://localhost:5000/api/files/abc123.stl',
          extension: 'stl',
        },
      },
    ]);
    expect(paths).toEqual(['/api/files/abc123.stl']);
  });

  it('executes inspect_3d_model and returns a model-3d attachment', async () => {
    global.fetch = jest.fn(async () =>
      ({
        ok: true,
        json: async () => ({
          status: 'success',
          fileName: 'abc.stl',
          originalName: 'gear.stl',
          fileUrl: '/api/files/abc.stl',
          extension: 'stl',
          sizeBytes: 1024,
          dimensionsMm: { x: 40, y: 40, z: 10 },
          buildVolumeMm: { x: 220, y: 220, z: 250 },
          fitsBuildVolume: true,
          fitsRotatedZ90: true,
          triangleCount: 512,
          isWatertight: true,
          volumeCm3: 5.5,
          filament: { name: 'PLA', densityGcm3: 1.24 },
          estimatedWeightGrams: { solid: 6.8, typicalPrint: 2.4 },
        }),
      }) as Response,
    ) as typeof fetch;

    const result = await inspect3dModelTool.execute(
      { file_id: 'file_1' },
      {
        conversationFiles: [
          {
            id: 'file_1',
            messageId: 'u1',
            role: 'user',
            fileId: 'abc',
            fileName: 'abc.stl',
            originalName: 'gear.stl',
            fileUrl: '/api/files/abc.stl',
            extension: 'stl',
            mimeType: 'model/stl',
            category: 'model_3d',
            sizeBytes: 1024,
          },
        ],
      },
    );

    expect(result.status).toBe('success');
    expect(result.attachment?.type).toBe('model-3d');
    expect(result.attachment?.url).toBe('http://localhost:5000/api/files/abc.stl');
    expect(result.attachment?.isWatertight).toBe(true);
  });

  it('executes image_to_stl using stagedImageId and returns a model-3d attachment', async () => {
    global.fetch = jest.fn(async () =>
      ({
        ok: true,
        json: async () => ({
          status: 'success',
          mode: 'keychain',
          shape: 'rounded_rect',
          fileName: 'gen123.stl',
          originalName: 'logo.stl',
          fileUrl: '/api/files/gen123.stl',
          extension: 'stl',
          sizeBytes: 20480,
          triangleCount: 2400,
          dimensionsMm: { x: 50, y: 55, z: 4.2 },
          holeDiameterMm: 4.0,
          isWatertight: true,
          summary: 'Generated keychain STL.',
        }),
      }) as Response,
    ) as typeof fetch;

    const result = await imageToStlTool.execute(
      { image_id: 'img_1', mode: 'keychain' },
      {
        conversationImages: [
          {
            id: 'img_1',
            source: 'generated',
            messageId: 'a1',
            role: 'assistant',
            fileName: 'logo.png',
            imageData: '/api/image-gen/images/logo.png',
            stagedImageId: 'logo.png',
          },
        ],
      },
    );

    expect(result.status).toBe('success');
    expect(result.attachment?.type).toBe('model-3d');
    expect(result.attachment?.mode).toBe('keychain');
    expect(result.attachment?.url).toBe('http://localhost:5000/api/files/gen123.stl');
  });

  it('executes search_3d_models and attaches normalized cards', async () => {
    global.fetch = jest.fn(async () =>
      ({
        ok: true,
        json: async () => ({
          status: 'success',
          query: 'phone stand',
          sourcesUsed: ['printables'],
          totalResults: 1,
          results: [
            {
              title: 'Foldable Phone Stand',
              author: 'Designer',
              source: 'printables',
              sourceDomain: 'printables.com',
              pageUrl: 'https://www.printables.com/model/123-stand',
              license: 'CC BY 4.0',
              tags: ['phone'],
            },
          ],
        }),
      }) as Response,
    ) as typeof fetch;

    const result = await search3dModelsTool.execute({ query: 'phone stand' });
    expect(result.status).toBe('success');
    expect(result.attachment?.type).toBe('model-3d-search');
    expect(result.attachment?.results).toHaveLength(1);
  });
});
