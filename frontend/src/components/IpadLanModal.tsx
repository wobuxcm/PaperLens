import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Download,
  FileCode2,
  Loader2,
  ShieldCheck,
  Tablet,
  Wifi,
  X,
} from 'lucide-react';
import { getLanInfo, getOfflineHtmlExportUrl } from '../api/client';
import type { LanInfoResponse, PaperSummary } from '../types/paper';

interface IpadLanModalProps {
  paper: PaperSummary | null;
  onClose: () => void;
  onNotify: (kind: 'success' | 'error' | 'info' | 'warning', title: string, detail?: string) => void;
}

export const IpadLanModal: React.FC<IpadLanModalProps> = ({ paper, onClose, onNotify }) => {
  const [lanInfo, setLanInfo] = useState<LanInfoResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedUrl, setSelectedUrl] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = async (): Promise<void> => {
      setIsLoading(true);
      try {
        const info = await getLanInfo();
        if (!active) {
          return;
        }
        setLanInfo(info);
        const primary = info.primary_lan_url ?? info.lan_urls[0] ?? null;
        setSelectedUrl(primary);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : '无法读取局域网状态';
        onNotify('error', '读取局域网信息失败', msg);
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

  const createLink = (address: string) => {
    const url = new URL(address);
    if (paper) url.searchParams.set('paper', paper.id);
    if (lanInfo?.pair_token) url.hash = 'pair=' + lanInfo.pair_token;
    return url.toString();
  };

  useEffect(() => {
    if (!lanInfo?.lan_mode || !lanInfo.pair_token || !selectedUrl) {
      setQrDataUrl(null);
      return;
    }
    let cancelled = false;
    const targetUrl = createLink(selectedUrl);
    QRCode.toDataURL(targetUrl, {
      width: 220,
      margin: 2,
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    })
      .then((dataUrl) => {
        if (!cancelled) {
          setQrDataUrl(dataUrl);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setQrDataUrl(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [lanInfo?.lan_mode, lanInfo?.pair_token, selectedUrl, paper]);

  const handleCopyUrl = async (url: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(createLink(url));
      setCopiedUrl(url);
      window.setTimeout(() => setCopiedUrl(null), 2000);
      onNotify('success', '已复制局域网访问地址');
    } catch {
      window.prompt('复制本次连接链接，请勿转发', createLink(url));
    }
  };

  const handleExportOfflineHtml = (): void => {
    if (!paper) {
      return;
    }
    const url = getOfflineHtmlExportUrl(paper.id);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${paper.title.slice(0, 48)}_PaperLens离线版.html`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    onNotify('success', '已开始下载 iPad 离线单文件 HTML', '可通过隔空投送 / iCloud / 微信发到 iPad 离线精读。');
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-dialog ipad-modal"
        role="dialog"
        aria-modal="true"
        aria-label="iPad 联机与离线阅读"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-title-group">
            <div className="modal-icon-badge teal">
              <Tablet size={18} />
            </div>
            <div>
              <h2>iPad 联机与离线阅读中心</h2>
              <p>局域网 Wi-Fi 实时同步（支持 PWA 全屏 + Apple Pencil），或导出单文件离线精读</p>
            </div>
          </div>
          <button type="button" className="modal-close-btn" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body ipad-modal-body">
          {/* Section 1: Wi-Fi LAN Mode & QR Code */}
          <section className="ipad-section">
            <div className="ipad-section-title">
              <Wifi size={15} />
              <h3>局域网实时联动（Wi-Fi + iPad PWA）</h3>
            </div>

            {isLoading ? (
              <div className="ipad-loading-row">
                <Loader2 size={16} className="spin" />
                正在检测本机网络与端口模式...
              </div>
            ) : lanInfo?.lan_mode && !lanInfo.pair_token ? (
              <p>当前设备已连接本机阅读服务。切换模式或重启电脑端服务后，请重新扫码。</p>
            ) : lanInfo?.lan_mode ? (
              <div className="lan-active-grid">
                <div className="lan-qr-card">
                  {qrDataUrl ? (
                    <img src={qrDataUrl} alt="iPad 局域网扫码连接二维码" className="lan-qr-img" />
                  ) : (
                    <div className="lan-qr-placeholder">未检测到可用局域网 IP</div>
                  )}
                  <span className="lan-qr-caption">用 iPad 相机扫码直连当前论文</span>
                </div>

                <div className="lan-info-pane">
                  <div className="lan-status-badge online">
                    <Wifi size={13} />
                    局域网模式已开启（端口 {lanInfo.port}）
                  </div>

                  {lanInfo.lan_urls.length > 0 && (
                    <div className="lan-url-list">
                      {lanInfo.lan_urls.map((url) => (
                        <div
                          key={url}
                          className={`lan-url-row ${selectedUrl === url ? 'active' : ''}`}
                          onClick={() => setSelectedUrl(url)}
                        >
                          <code>{url}</code>
                          <button
                            type="button"
                            className="mini-action-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleCopyUrl(url);
                            }}
                          >
                            {copiedUrl === url ? <Check size={12} /> : <Copy size={12} />}
                            {copiedUrl === url ? '已复制' : '复制'}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <p className="pl-tip">二维码和复制链接含本次连接凭证，请勿转发。仅在可信 Wi-Fi 使用。电脑端服务重启后请重新扫码。</p>
                  <div className="pwa-steps-box">
                    <strong>Safari「添加到主屏幕」3 步变原生 App：</strong>
                    <ol>
                      <li>确保 iPad 与本机 Windows 处于同一 Wi-Fi，用 Safari 扫码打开上方链接。</li>
                      <li>点击 Safari 右上角「分享」图标，选择「添加到主屏幕」。</li>
                      <li>从桌面 PaperLens 图标启动，即可全屏无地址栏阅读并支持 Apple Pencil 划译。</li>
                    </ol>
                  </div>
                </div>
              </div>
            ) : (
              <div className="lan-secure-card">
                <div className="lan-status-badge secure">
                  <ShieldCheck size={14} />
                  当前为仅本机安全模式（{lanInfo?.local_url ?? 'http://127.0.0.1:8765'}）
                </div>
                <p>
                  默认仅监听本机回环地址 <code>127.0.0.1</code>。需要在
                  iPad 上阅读时，请右键 Windows 托盘中的 PaperLens，选择「允许 iPad 局域网连接」，也可双击下方启动器。
                </p>
                <div className="lan-command-pill">
                  <code>启动看论文工具-iPad局域网版.bat</code>
                  <span>（或 PowerShell 运行 <code>.\start_paper_lens.ps1 -Lan</code>）</span>
                </div>
                <p className="lan-secure-sub">
                  切换完成后，重新打开此面板，用 iPad 相机扫码。
                </p>
              </div>
            )}
          </section>

          {/* Section 2: Standalone Offline HTML Export */}
          <section className="ipad-section offline-export-section">
            <div className="ipad-section-title">
              <FileCode2 size={15} />
              <h3>iPad 离线单文件 HTML 导出（电脑关机也能看）</h3>
            </div>
            <p className="offline-desc">
              将当前论文的双层英中逐句内容、模式 1 聚光灯、模式 2 刮刮乐（带本地浏览器记忆与一键复位）、模式
              3 已缓存逐词直注及精读笔记打包为 <strong>单个独立 HTML 文件</strong>。零依赖、无需联网、直接用
              iPad Safari 打开即可完整精读！
            </p>
            <div className="offline-action-row">
              {paper ? (
                <>
                  <span className="offline-paper-name" title={paper.title}>
                    当前论文：{paper.title}
                  </span>
                  <button
                    type="button"
                    className="btn-hero-primary"
                    onClick={handleExportOfflineHtml}
                  >
                    <Download size={15} />
                    导出 iPad 离线单文件 HTML
                  </button>
                </>
              ) : (
                <span className="offline-empty-hint">请先在左侧选择一篇论文后再导出离线 HTML。</span>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
