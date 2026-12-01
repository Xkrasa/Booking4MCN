/**
 * 紧凑图片上传卡槽验收（Ticket 06）。
 *
 * 渲染 seam：react-dom/server 静态渲染 + React.createElement（.ts 无 JSX），
 * 覆盖空态（点击/Ctrl+V 提示与隐藏原生文件控件）、上传中禁用态与预览更换态。
 */
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { ImageUploadSlot } from '@/components/image-upload-slot';

const render = (element: React.ReactElement): string =>
  renderToStaticMarkup(element);

describe('ImageUploadSlot：紧凑图片上传卡槽', () => {
  it('空态：隐藏原生 file input，渲染可聚焦触发按钮并包含 Ctrl+V 粘贴提示', () => {
    const html = render(
      React.createElement(ImageUploadSlot, {
        id: 'before-image',
        value: '',
        uploading: false,
        onPickFile: () => {},
        previewAlt: '调试前照片',
      }),
    );

    expect(html).toContain('data-slot="image-upload-slot"');
    expect(html).toContain('id="before-image"');
    expect(html).toContain('class="hidden"');
    expect(html).toContain('Ctrl+V');
    expect(html).not.toContain('<img');
  });

  it('uploading=true 时展示上传中状态并禁用触发按钮', () => {
    const html = render(
      React.createElement(ImageUploadSlot, {
        id: 'before-image',
        value: '',
        uploading: true,
        onPickFile: () => {},
        previewAlt: '调试前照片',
      }),
    );

    expect(html).toContain('上传中');
    expect(html).toContain('disabled=""');
  });

  it('已传图预览态：展示缩略图与更换按钮且保留关联 id', () => {
    const html = render(
      React.createElement(ImageUploadSlot, {
        id: 'feedback-image',
        value: '/runtime/api/v1/storage/object/demo.png',
        uploading: false,
        onPickFile: () => {},
        previewAlt: '调试后照片',
      }),
    );

    expect(html).toContain('<img');
    expect(html).toContain('alt="调试后照片"');
    expect(html).toContain('id="feedback-image"');
    expect(html).toContain('更换图片');
  });
});
