import React from 'react';
import { Columns2, FileSearch, PenTool, Sparkles, Upload } from 'lucide-react';

export interface EmptyPaperWorkspaceProps {
  isSampleLoading: boolean;
  onLoadSample: () => Promise<void>;
  onOpenUpload: () => void;
}

export const EmptyPaperWorkspace: React.FC<EmptyPaperWorkspaceProps> = ({
  isSampleLoading,
  onLoadSample,
  onOpenUpload,
}) => {
  return (
    <div className="reflow-scroll landing-stage">
      <div className="optics-hero-card">
        <div className="optics-hero-bg" aria-hidden="true" />
        <div className="optics-hero-content">
          <div className="hero-kicker">
            <img src="/assets/app-icon.webp" alt="PaperLens" className="hero-app-icon" />
            <span>PaperLens · 英文学术论文精读工作台</span>
          </div>
          <h1 className="hero-title">专注每一篇英文学术论文的深度精读</h1>
          <p className="hero-subtitle">
            聚焦两大主力视图：<strong>双语对照</strong> 与 <strong>原版 PDF</strong>。支持逐段精准联动译文、单句词典直注、钢笔/荧光笔手写批注与套索圈问、推公式草稿纸、30 秒速览卡及 Markdown 精读归档。
          </p>

          <div className="hero-cta-row">
            <button
              type="button"
              className="btn-hero-primary"
              onClick={() => void onLoadSample()}
              disabled={isSampleLoading}
            >
              <Sparkles size={16} />
              {isSampleLoading ? '正在加载示例论文...' : '加载示例论文'}
            </button>
            <button type="button" className="btn-hero-secondary" onClick={onOpenUpload}>
              <Upload size={16} />
              上传本地英文 PDF
            </button>
          </div>

          <div className="hero-mode-grid">
            <div className="hero-mode-card">
              <div className="hero-mode-icon teal">
                <Columns2 size={18} />
              </div>
              <h3>双语对照阅读</h3>
              <p>原版 PDF 与连贯中文译文左右联动、双向高亮定位，支持智能去白边、单句词典直注与沉浸阅读。</p>
            </div>
            <div className="hero-mode-card">
              <div className="hero-mode-icon amber">
                <FileSearch size={18} />
              </div>
              <h3>原版 PDF 精读</h3>
              <p>高清原版页面渲染、图表/公式/引文速览与悬浮钉图、手写钢笔/荧光笔批注及右键/长按速记卡片。</p>
            </div>
            <div className="hero-mode-card">
              <div className="hero-mode-icon slate">
                <PenTool size={18} />
              </div>
              <h3>手写批注与 AI 研读</h3>
              <p>支持 Apple Pencil 手写墨迹、套索圈选问 AI 或转 LaTeX 公式、无边推公式草稿纸与 30 秒速览卡。</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
