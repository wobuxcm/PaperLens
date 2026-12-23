import React, { useEffect, useMemo, useState } from 'react';
import { BookMarked, Plus, Save, Search, Trash2, X } from 'lucide-react';
import { getGlossary, updateGlossary } from '../api/client';
import type { GlossaryTerm } from '../types/paper';

interface GlossaryModalProps {
  onClose: () => void;
  onNotify: (kind: 'success' | 'error' | 'info' | 'warning', title: string, detail?: string) => void;
}

export const GlossaryModal: React.FC<GlossaryModalProps> = ({ onClose, onNotify }) => {
  const [terms, setTerms] = useState<GlossaryTerm[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [newEn, setNewEn] = useState('');
  const [newZh, setNewZh] = useState('');
  const [newCategory, setNewCategory] = useState('通用');

  useEffect(() => {
    let active = true;
    const load = async (): Promise<void> => {
      setIsLoading(true);
      try {
        const res = await getGlossary();
        if (active) {
          setTerms(res.terms);
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : '加载词表失败';
        onNotify('error', '读取专业术语表失败', msg);
      } finally {
        if (active) {
          setIsLoading(false);
        }
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [onNotify]);

  const filteredTerms = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return terms.map((term, originalIndex) => ({ term, originalIndex }));
    }
    return terms
      .map((term, originalIndex) => ({ term, originalIndex }))
      .filter(
        ({ term }) =>
          term.en.toLowerCase().includes(q) ||
          term.zh.toLowerCase().includes(q) ||
          term.category.toLowerCase().includes(q),
      );
  }, [terms, searchQuery]);

  const handleAddTerm = (): void => {
    const en = newEn.trim();
    const zh = newZh.trim();
    if (!en || !zh) {
      onNotify('warning', '请同时填写英文术语与中文标准译法');
      return;
    }
    setTerms((prev) => [{ en, zh, category: newCategory.trim() || '通用' }, ...prev]);
    setNewEn('');
    setNewZh('');
  };

  const handleUpdateTerm = (index: number, field: keyof GlossaryTerm, value: string): void => {
    setTerms((prev) =>
      prev.map((item, idx) => (idx === index ? { ...item, [field]: value } : item)),
    );
  };

  const handleRemoveTerm = (index: number): void => {
    setTerms((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleSave = async (): Promise<void> => {
    const cleaned = terms
      .map((t) => ({
        en: t.en.trim(),
        zh: t.zh.trim(),
        category: t.category.trim() || '通用',
      }))
      .filter((t) => t.en.length > 0 && t.zh.length > 0);

    setIsSaving(true);
    try {
      const res = await updateGlossary(cleaned);
      setTerms(cleaned);
      onNotify(
        'success',
        `专业术语表已保存（共 ${res.count} 条）`,
        '后续翻译提示词与模式 3 逐词直注将立即生效。',
      );
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '保存词表失败';
      onNotify('error', '保存词表失败', msg);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-dialog glossary-modal"
        role="dialog"
        aria-modal="true"
        aria-label="自定义专业术语表"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-title-group">
            <div className="modal-icon-badge teal">
              <BookMarked size={18} />
            </div>
            <div>
              <h2>专业术语表（{terms.length} 条）</h2>
              <p>支持任意学科自由增删，同步驱动翻译提示词与模式 3 逐词直注高亮匹配</p>
            </div>
          </div>
          <button type="button" className="modal-close-btn" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body glossary-body">
          <div className="glossary-controls">
            <div className="search-input-box">
              <Search size={14} />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="检索英文术语、中文译法或学科分类..."
              />
            </div>

            <div className="glossary-add-row">
              <input
                type="text"
                value={newEn}
                onChange={(e) => setNewEn(e.target.value)}
                placeholder="英文术语 (如 attention / metalens)"
              />
              <input
                type="text"
                value={newZh}
                onChange={(e) => setNewZh(e.target.value)}
                placeholder="中文译法 (如 注意力机制 / 超透镜)"
              />
              <input
                type="text"
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                placeholder="分类"
                className="category-input"
              />
              <button type="button" className="btn-primary-sm" onClick={handleAddTerm}>
                <Plus size={14} />
                新增
              </button>
            </div>
          </div>

          <div className="glossary-table-wrap">
            {isLoading ? (
              <div className="glossary-loading">正在读取词表...</div>
            ) : (
              <table className="glossary-table">
                <thead>
                  <tr>
                    <th>英文术语</th>
                    <th>标准中文译法</th>
                    <th>领域分类</th>
                    <th className="col-action">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTerms.map(({ term, originalIndex }) => (
                    <tr key={`${originalIndex}-${term.en}`}>
                      <td>
                        <input
                          type="text"
                          value={term.en}
                          onChange={(e) => handleUpdateTerm(originalIndex, 'en', e.target.value)}
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          value={term.zh}
                          onChange={(e) => handleUpdateTerm(originalIndex, 'zh', e.target.value)}
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          value={term.category}
                          onChange={(e) =>
                            handleUpdateTerm(originalIndex, 'category', e.target.value)
                          }
                        />
                      </td>
                      <td className="col-action">
                        <button
                          type="button"
                          className="row-delete-btn"
                          onClick={() => handleRemoveTerm(originalIndex)}
                          title="删除术语"
                          aria-label={`删除 ${term.en}`}
                        >
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn-secondary-sm" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn-primary-sm"
            onClick={() => void handleSave()}
            disabled={isSaving || isLoading}
          >
            <Save size={14} />
            {isSaving ? '正在保存词表...' : '保存词表更改'}
          </button>
        </div>
      </div>
    </div>
  );
};
