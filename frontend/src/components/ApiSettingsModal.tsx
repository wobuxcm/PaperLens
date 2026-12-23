import React, { useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Loader2,
  Save,
  Settings2,
  ShieldCheck,
  X,
} from 'lucide-react';
import { testLlmConnection } from '../api/client';
import type { ApiSettings, LlmTestResponse, ServerLlmStatus } from '../types/paper';

interface ApiSettingsModalProps {
  settings: ApiSettings;
  llmStatus: ServerLlmStatus | null;
  selectedServerModel: string;
  useServerApiForGloss: boolean;
  onSave: (nextCustom: ApiSettings, nextServerModel: string, nextUseServerGloss: boolean) => void;
  onClose: () => void;
}

export const ApiSettingsModal: React.FC<ApiSettingsModalProps> = ({
  settings,
  llmStatus,
  selectedServerModel,
  useServerApiForGloss,
  onSave,
  onClose,
}) => {
  const [draftCustom, setDraftCustom] = useState<ApiSettings>({ ...settings });
  const [draftServerModel, setDraftServerModel] = useState<string>(
    selectedServerModel || llmStatus?.default_model || '',
  );
  const [draftUseServerGloss, setDraftUseServerGloss] = useState<boolean>(useServerApiForGloss);
  const [showKey, setShowKey] = useState(false);
  const [showCustomOverride, setShowCustomOverride] = useState(!llmStatus?.configured);

  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<LlmTestResponse | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const serverConfigured = Boolean(llmStatus?.configured);
  const availableModels =
    llmStatus?.available_models && llmStatus.available_models.length > 0
      ? llmStatus.available_models
      : llmStatus?.default_model
        ? [llmStatus.default_model]
        : [];

  const handleTestConnectivity = async (): Promise<void> => {
    setIsTesting(true);
    setTestResult(null);
    setTestError(null);
    try {
      const res = await testLlmConnection({
        use_server_default: true,
        model: draftServerModel || llmStatus?.default_model || undefined,
      });
      setTestResult(res);
      if (!res.ok) {
        setTestError(res.error || '连通性测试未通过');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '测试请求失败';
      setTestError(msg);
    } finally {
      setIsTesting(false);
    }
  };

  const handleSubmit = (e: React.FormEvent): void => {
    e.preventDefault();
    onSave(draftCustom, draftServerModel, draftUseServerGloss);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-dialog settings-modal api-settings-wide"
        role="dialog"
        aria-modal="true"
        aria-label="大模型 API 与模式 3 词注设置"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-title-group">
            <div className="modal-icon-badge teal">
              <Settings2 size={18} />
            </div>
            <div>
              <h2>大模型 API 设置</h2>
              <p>可使用电脑端的默认模型，或临时填写兼容接口。自定义密钥仅用于当前窗口。</p>
            </div>
          </div>
          <button type="button" className="modal-close-btn" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="modal-body relay-stack">
            {/* Top Section: Server-Managed Default LLM (Alibaba Bailian / DashScope) */}
            <section className="server-llm-card">
              <div className="server-llm-head">
                <div className="server-llm-title-row">
                  <span className="server-llm-badge">
                    <ShieldCheck size={14} />
                    后端默认大模型（{llmStatus?.provider_label || '阿里云百炼 · DashScope'}）
                  </span>
                  {serverConfigured ? (
                    <span className="status-chip-connected">已接通</span>
                  ) : (
                    <span className="status-chip-unconfigured">未配置</span>
                  )}
                </div>
                <p className="server-llm-security-note">
                  密钥仅由本机 Python 后端只读引用，绝不写入浏览器、前端代码或局域网响应
                </p>
              </div>

              {serverConfigured && llmStatus ? (
                <>
                  <div className="server-kv-grid">
                    <div className="server-kv-item">
                      <span>接口地址</span>
                      <code>{llmStatus.base_url}</code>
                    </div>
                    <div className="server-kv-item">
                      <span>脱敏密钥</span>
                      <code className="masked-key-pill">{llmStatus.key_masked || '已隐藏'}</code>
                    </div>
                    {llmStatus.key_source && (
                      <div className="server-kv-item full-span">
                        <span>凭据来源</span>
                        <code>{llmStatus.key_source}</code>
                      </div>
                    )}
                  </div>

                  <div className="server-model-test-row">
                    <label className="form-field server-model-field">
                      <span>默认模型</span>
                      <select
                        className="model-select"
                        value={draftServerModel}
                        onChange={(e) => setDraftServerModel(e.target.value)}
                      >
                        {availableModels.map((modelName) => (
                          <option key={modelName} value={modelName}>
                            {modelName}
                            {modelName === llmStatus.default_model ? '（默认推荐）' : ''}
                          </option>
                        ))}
                      </select>
                    </label>

                    <button
                      type="button"
                      className="btn-test-llm"
                      disabled={isTesting}
                      onClick={() => void handleTestConnectivity()}
                    >
                      {isTesting ? (
                        <Loader2 size={14} className="spin" />
                      ) : (
                        <Activity size={14} />
                      )}
                      {isTesting ? '正在测试...' : '测试连通性'}
                    </button>
                  </div>

                  {testResult?.ok && (
                    <div className="llm-test-banner ok" role="status">
                      <CheckCircle2 size={15} />
                      <span>
                        连接成功 · <strong>{testResult.model}</strong> · {testResult.latency_ms}ms
                      </span>
                    </div>
                  )}

                  {testError && (
                    <div className="llm-test-banner fail" role="alert">
                      <AlertCircle size={15} />
                      <span>连接失败：{testError}</span>
                    </div>
                  )}

                  <div className="gloss-ai-toggle-box">
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={draftUseServerGloss}
                        onChange={(e) => setDraftUseServerGloss(e.target.checked)}
                      />
                      <strong>模式 3 逐词直注默认使用阿里云百炼语境词注</strong>
                    </label>
                    <p>
                      关闭时走 0 费用离线词典秒出（点击词注卡片的「重注」仍可单句调用大模型精注）；开启后每次划句直接按论文学术语境精准释义。
                    </p>
                  </div>
                </>
              ) : (
                <p className="api-notice" style={{ margin: 0 }}>
                  当前未检测到后端默认 API 配置（<code>backend/.env</code>）。你仍可在「翻译 → 外部 AI
                  接力」中零成本导入译文，或在下方临时填入自定义 OpenAI 兼容 API。
                </p>
              )}
            </section>

            {/* Bottom Section: Optional Custom Runtime API Override */}
            <div className="collapsible-override-wrap">
              <button
                type="button"
                className="collapsible-override-toggle"
                onClick={() => setShowCustomOverride((prev) => !prev)}
              >
                <span>自定义外部 API（可选覆盖）</span>
                {showCustomOverride ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              </button>

              {showCustomOverride && (
                <div className="custom-override-panel">
                  <div className="form-grid">
                    <label className="form-field full-span">
                      <span>OpenAI 兼容 Base URL</span>
                      <input
                        type="url"
                        value={draftCustom.baseUrl}
                        onChange={(e) =>
                          setDraftCustom({ ...draftCustom, baseUrl: e.target.value })
                        }
                        placeholder="https://api.deepseek.com/v1"
                      />
                    </label>

                    <label className="form-field full-span">
                      <span>模型名称 (Model)</span>
                      <input
                        type="text"
                        value={draftCustom.model}
                        onChange={(e) => setDraftCustom({ ...draftCustom, model: e.target.value })}
                        placeholder="deepseek-chat"
                      />
                    </label>

                    <label className="form-field full-span">
                      <span>API Key</span>
                      <div className="password-input-wrap">
                        <input
                          type={showKey ? 'text' : 'password'}
                          value={draftCustom.apiKey}
                          onChange={(e) =>
                            setDraftCustom({ ...draftCustom, apiKey: e.target.value })
                          }
                          placeholder="选填，运行时传递，绝不硬编码"
                          autoComplete="off"
                        />
                        <button
                          type="button"
                          className="eye-toggle-btn"
                          onClick={() => setShowKey((prev) => !prev)}
                        >
                          {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                      </div>
                    </label>
                  </div>

                  <div className="checkbox-stack">
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={draftCustom.useApiForGloss}
                        onChange={(e) =>
                          setDraftCustom({ ...draftCustom, useApiForGloss: e.target.checked })
                        }
                      />
                      <span>使用此自定义 API 替代模式 3 逐词直注</span>
                    </label>

                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={draftCustom.rememberInBrowser}
                        onChange={(e) =>
                          setDraftCustom({ ...draftCustom, rememberInBrowser: e.target.checked })
                        }
                      />
                      <span>记住接口地址、模型和词注偏好，密钥仅在本次窗口内使用</span>
                    </label>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="modal-footer">
            <button type="button" className="btn-secondary-sm" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="btn-primary-sm">
              <Save size={14} />
              应用设置
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
