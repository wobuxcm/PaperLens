import React from 'react';
import { BookOpenCheck, ShieldCheck, X } from 'lucide-react';

interface ZoteroGuideModalProps {
  zoteroDataDir: string | null;
  onClose: () => void;
}

export const ZoteroGuideModal: React.FC<ZoteroGuideModalProps> = ({ zoteroDataDir, onClose }) => {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-dialog settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Zotero 双击联动指南"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-title-group">
            <div className="modal-icon-badge teal">
              <BookOpenCheck size={18} />
            </div>
            <div>
              <h2>Zotero 双击联动配置指南</h2>
              <p>在 Zotero 中双击任意 PDF，直接呼出 PaperLens 双层精读窗口</p>
            </div>
          </div>
          <button type="button" className="modal-close-btn" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body zotero-guide-body">
          <div className="zotero-safety-banner">
            <ShieldCheck size={16} />
            <span>
              <strong>只读导入。</strong>PaperLens 不修改{' '}
              <code>{zoteroDataDir || 'Zotero 数据目录'}</code>{' '}
              内的任何原文件或数据库，所有译文与刮开进度独立保存在本工具 <code>data/</code> 目录。
            </span>
          </div>

          <ol className="zotero-steps-list">
            <li>
              <strong>打开 Zotero 设置</strong>
              <p>在 Zotero 顶部菜单点击「编辑 → 设置」（或按快捷键 <code>Ctrl + ,</code>）。</p>
            </li>
            <li>
              <strong>定位「文件处理」选项</strong>
              <p>进入左侧「常规（General）」→ 找到「文件处理（File Handling）」中的「打开 PDF 使用」。</p>
            </li>
            <li>
              <strong>选择 PaperLens 桌面程序</strong>
              <p>
                下拉选择「自定义...（Custom...）」，选中工具目录中的
                <code className="block-code">PaperLens.exe</code>
              </p>
            </li>
            <li>
              <strong>完成！双击即读</strong>
              <p>
                以后在 Zotero 中双击任意 PDF，系统会自动复用已运行的 PaperLens 服务并直接定位到该论文（自动按文件哈希去重，不重复导入）。
              </p>
            </li>
          </ol>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn-primary-sm" onClick={onClose}>
            知道了
          </button>
        </div>
      </div>
    </div>
  );
};
