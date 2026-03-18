"use client"

import { useState, useEffect, useCallback, useRef } from "react"

// Все /api/* запросы проксируются через Next.js rewrite → 127.0.0.1:9001
const API_URL = ""

// ==================== ТИПЫ ====================
interface PM2Status {
  name: string
  status: string
}

interface Repo {
  key: string
  name: string
  path: string
  branch: string
  target_branch: string
  last_commit: string
  commit_hash: string
  ahead: number
  behind: number
  ahead_main?: number
  behind_main?: number
  diff_with_main?: {
    stat?: string
    files?: Array<{ status: string, file: string, source?: string }>
    files_count?: number
    files_in_preview?: number
    files_in_main?: number
  }
  ahead_staging?: number
  behind_staging?: number
  synced_with_staging?: boolean
  diff_with_staging?: {
    files?: Array<{ status: string, file: string, source?: string }>
    files_count?: number
    files_in_preview?: number
    files_in_staging?: number
  }
  uncommitted: number
  pm2: PM2Status[]
  http_status: string
  port: number
  color: string
  synced: boolean
  synced_with_main?: boolean
}

interface UncommittedFile {
  status: string
  file: string
  diff?: string
}

interface ConflictBlock {
  block_num: number
  line_start: number
  line_end: number
  ours: string
  theirs: string
  context_before: string
  context_after: string
  ours_lines_count: number
  theirs_lines_count: number
}

interface ConflictFile {
  file: string
  status: string
  ours?: string
  theirs?: string
  conflict_blocks?: ConflictBlock[]
  blocks_count?: number
  unified_diff?: string
}

interface LogEntry {
  id: number
  username: string
  action: string
  repo: string | null
  details: string | null
  status: string
  created_at: string
}

// Перевод действий на русский
const ACTION_NAMES: Record<string, string> = {
  "pull": "Обновить",
  "push": "Отправить",
  "force-push": "Принудительная отправка",
  "commit": "Закоммитить",
  "merge": "Слияние",
  "merge_to_staging": "В staging",
  "merge_from_staging": "Из staging",
  "build": "Сборка",
  "restart": "Перезапуск",
  "restart_api": "Перезапуск API",
  "reset": "Откат",
  "deploy": "Деплой",
  "login": "Вход",
  "discard-all": "Отмена всех изменений",
  "discard-file": "Отмена изменений файла"
}

// Тип для коммита
interface Commit {
  hash: string
  date: string
  message: string
}

// Тип для PM2 лога
interface PM2Log {
  timestamp: string
  process: string
  level: "info" | "error" | "warn" | "debug"
  message: string
  raw: string
}

// ==================== КОМПОНЕНТЫ ====================

// Компонент для отображения ошибок с деталями
function ErrorMessage({
  message,
  onClose
}: {
  message: {
    type: "success" | "error";
    text: string;
    details?: {
      error?: string;
      output?: string;
      stdout?: string;
      stderr?: string;
      command?: string;
      cwd?: string;
      returncode?: number;
      errors?: Array<{ process: string; command: string; error: string; output: string }>;
    }
  };
  onClose: () => void;
}) {
  const [expanded, setExpanded] = useState(false)

  if (message.type === "success") {
    return (
      <div className="max-w-7xl mx-auto px-4 mt-4">
        <div className="px-4 py-3 rounded-lg flex items-center justify-between bg-green-50 text-green-700 border border-green-200">
          <span>✓ {message.text}</span>
          <button onClick={onClose} className="text-xl hover:opacity-70">&times;</button>
        </div>
      </div>
    )
  }

  const hasDetails = message.details && (
    message.details.command ||
    message.details.output ||
    (message.details as any).stdout ||
    (message.details as any).stderr ||
    message.details.cwd ||
    message.details.errors ||
    message.details.error
  )

  return (
    <div className="max-w-7xl mx-auto px-4 mt-4">
      <div className="bg-red-50 text-red-700 border border-red-200 rounded-lg">
        <div className="px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-3 flex-1 flex-wrap">
            <span className="font-medium">✗ {message.text}</span>
            {hasDetails ? (
              <button
                onClick={() => setExpanded(!expanded)}
                className="text-sm px-3 py-1.5 bg-red-200 hover:bg-red-300 rounded font-medium border border-red-300 transition-colors"
              >
                {expanded ? "▼ Скрыть детали" : "▶ Показать детали"}
              </button>
            ) : (
              <span className="text-xs text-red-600 italic">(Детали ошибки недоступны)</span>
            )}
          </div>
          <button onClick={onClose} className="text-xl hover:opacity-70 ml-2 flex-shrink-0">&times;</button>
        </div>

        {expanded && hasDetails && message.details && (
          <div className="px-4 pb-4 border-t border-red-200 pt-3 space-y-3 text-sm">
            {message.details.command && (
              <div>
                <div className="font-semibold text-red-800 mb-1">Выполненная команда:</div>
                <div className="bg-red-100 rounded p-2 font-mono text-xs break-all">
                  {message.details.cwd && (
                    <div className="text-red-600 mb-1">cd {message.details.cwd}</div>
                  )}
                  {message.details.command}
                </div>
              </div>
            )}

            {message.details.returncode !== undefined && (
              <div>
                <span className="font-semibold text-red-800">Код возврата: </span>
                <span className="font-mono">{message.details.returncode}</span>
              </div>
            )}

            {message.details.error && (
              <div>
                <div className="font-semibold text-red-800 mb-1">Текст ошибки:</div>
                <div className="bg-red-100 rounded p-2 font-mono text-xs whitespace-pre-wrap break-all max-h-60 overflow-y-auto border border-red-200">
                  {message.details.error}
                </div>
              </div>
            )}

            {(message.details as any).stderr && (
              <div>
                <div className="font-semibold text-red-800 mb-1">Stderr (ошибки):</div>
                <div className="bg-red-200 rounded p-2 font-mono text-xs whitespace-pre-wrap break-all max-h-60 overflow-y-auto border border-red-300">
                  {(message.details as any).stderr}
                </div>
              </div>
            )}

            {(message.details as any).stdout && (
              <div>
                <div className="font-semibold text-red-800 mb-1">Stdout (вывод):</div>
                <div className="bg-red-100 rounded p-2 font-mono text-xs whitespace-pre-wrap break-all max-h-60 overflow-y-auto border border-red-200">
                  {(message.details as any).stdout}
                </div>
              </div>
            )}

            {message.details.output && (
              <div>
                <div className="font-semibold text-red-800 mb-1">Полный вывод команды:</div>
                <div className="bg-red-100 rounded p-2 font-mono text-xs whitespace-pre-wrap break-all max-h-96 overflow-y-auto border border-red-200">
                  {message.details.output}
                </div>
              </div>
            )}

            {message.details.errors && message.details.errors.length > 0 && (
              <div>
                <div className="font-semibold text-red-800 mb-2">Ошибки по процессам:</div>
                <div className="space-y-2">
                  {message.details.errors.map((err, idx) => (
                    <div key={idx} className="bg-red-100 rounded p-2">
                      <div className="font-semibold mb-1">{err.process}:</div>
                      {err.command && (
                        <div className="text-xs font-mono mb-1 text-red-600">Команда: {err.command}</div>
                      )}
                      {err.error && (
                        <div className="text-xs whitespace-pre-wrap break-all">{err.error}</div>
                      )}
                      {err.output && (
                        <div className="text-xs font-mono mt-1 whitespace-pre-wrap break-all opacity-75">{err.output}</div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function LoginForm({ onLogin }: { onLogin: (token: string, username: string) => void }) {
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)
    setError("")

    try {
      const res = await fetch(`${API_URL}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password })
      })

      const data = await res.json()

      if (res.ok) {
        localStorage.setItem("git_flow_token", data.access_token)
        localStorage.setItem("git_flow_username", data.username)
        onLogin(data.access_token, data.username)
      } else {
        setError(data.detail || "Ошибка авторизации")
      }
    } catch {
      setError("Не удалось подключиться к серверу")
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-100">
      <div className="bg-white p-8 rounded-xl shadow-lg w-full max-w-md">
        <div className="text-center mb-6">
          <h1 className="text-2xl font-bold text-slate-800">Git Flow Panel</h1>
          <p className="text-slate-500 mt-1">Панель управления</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Логин</label>
            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              placeholder="admin"
              required
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Пароль</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              placeholder="••••••••"
              required
            />
          </div>

          {error && (
            <div className="bg-red-50 text-red-600 px-4 py-2 rounded-lg text-sm">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2 bg-blue-600 text-white rounded-lg font-medium hover:bg-blue-700 disabled:opacity-50 transition-colors"
          >
            {loading ? "Вход..." : "Войти"}
          </button>
        </form>
      </div>
    </div>
  )
}

function StatusBadge({ status }: { status: string }) {
  const getColor = () => {
    if (status === "online" || status === "200") return "bg-green-100 text-green-700"
    if (status === "stopped" || status === "errored") return "bg-red-100 text-red-700"
    return "bg-yellow-100 text-yellow-700"
  }

  const getLabel = () => {
    if (status === "online") return "работает"
    if (status === "200") return "OK"
    if (status === "stopped") return "остановлен"
    if (status === "errored") return "ошибка"
    return status
  }

  return (
    <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${getColor()}`}>
      {getLabel()}
    </span>
  )
}

function HelpModal({ onClose }: { onClose: () => void }) {
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto animate-fadeIn">
        <div className="sticky top-0 bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between">
          <h2 className="text-xl font-bold text-slate-800">📖 Инструкция</h2>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 text-2xl">&times;</button>
        </div>

        <div className="px-6 py-4 space-y-6 text-sm text-slate-700">
          {/* Иерархия */}
          <section>
            <h3 className="font-semibold text-lg text-slate-800 mb-3">🏗️ Как устроена система</h3>
            <div className="bg-slate-50 rounded-lg p-4 text-center">
              <div className="flex flex-col items-center gap-2">
                <div className="bg-green-100 text-green-800 px-4 py-2 rounded-lg font-medium">
                  🟢 PROD — рабочая версия для пользователей
                </div>
                <div className="text-slate-400">↑ Деплой</div>
                <div className="bg-amber-100 text-amber-800 px-4 py-2 rounded-lg font-medium">
                  🟡 STAGING — тестовая версия
                </div>
                <div className="text-slate-400">↑ Перенос</div>
                <div className="flex gap-2">
                  <div className="bg-indigo-100 text-indigo-800 px-3 py-1 rounded text-xs">Preview Admin</div>
                  <div className="bg-pink-100 text-pink-800 px-3 py-1 rounded text-xs">Preview Rustam</div>
                  <div className="bg-violet-100 text-violet-800 px-3 py-1 rounded text-xs">Preview Shahin</div>
                </div>
                <div className="text-slate-500 text-xs mt-1">Рабочие копии для разработчиков</div>
              </div>
            </div>
          </section>

          {/* Кнопки */}
          <section>
            <h3 className="font-semibold text-lg text-slate-800 mb-3">🔘 Что делает каждая кнопка</h3>
            <div className="space-y-4">

              <div className="border-l-4 border-slate-300 pl-4">
                <div className="font-medium text-slate-800">Обновить</div>
                <p className="text-slate-600 mt-1">
                  Скачивает последние изменения из удалённого репозитория.
                  Нужна если кто-то другой работал в той же ветке с другого компьютера.
                </p>
              </div>

              <div className="border-l-4 border-purple-400 pl-4">
                <div className="font-medium text-slate-800">Отправить</div>
                <p className="text-slate-600 mt-1">
                  Отправляет твои закоммиченные изменения на сервер.
                  После этого другие смогут их увидеть и скачать.
                </p>
              </div>

              <div className="border-l-4 border-slate-300 pl-4">
                <div className="font-medium text-slate-800">Перезапустить</div>
                <p className="text-slate-600 mt-1">
                  Перезапускает приложение чтобы применить изменения в коде.
                  Как перезагрузка программы.
                </p>
              </div>

              <div className="border-l-4 border-slate-300 pl-4">
                <div className="font-medium text-slate-800">Собрать</div>
                <p className="text-slate-600 mt-1">
                  Компилирует frontend для продакшена.
                  Только для PROD и STAGING.
                </p>
              </div>

              <div className="border-l-4 border-indigo-400 pl-4">
                <div className="font-medium text-slate-800">← Синхр. с main</div>
                <p className="text-slate-600 mt-1">
                  Забирает последние изменения из основной версии (main) в твою рабочую копию.
                  Нужна чтобы не отставать от коллег.
                </p>
              </div>

              <div className="border-l-4 border-cyan-400 pl-4">
                <div className="font-medium text-slate-800">→ В staging</div>
                <p className="text-slate-600 mt-1">
                  Переносит твои изменения из preview в staging для тестирования.
                  Используй когда твоя работа готова к проверке.
                </p>
              </div>

              <div className="border-l-4 border-teal-400 pl-4">
                <div className="font-medium text-slate-800">← Из staging</div>
                <p className="text-slate-600 mt-1">
                  Подтягивает изменения из staging в твой preview.
                  Используй чтобы синхронизироваться с тем, что уже протестировано.
                </p>
              </div>

              <div className="border-l-4 border-blue-400 pl-4">
                <div className="font-medium text-slate-800">← Слить main</div>
                <p className="text-slate-600 mt-1">
                  Обновляет staging свежими изменениями из основной версии.
                </p>
              </div>

              <div className="border-l-4 border-green-400 pl-4">
                <div className="font-medium text-slate-800">Деплой ← staging</div>
                <p className="text-slate-600 mt-1">
                  Переносит протестированные изменения из staging в PROD.
                  После этого изменения увидят все пользователи.
                </p>
              </div>
            </div>
          </section>

          {/* Рабочий процесс */}
          <section>
            <h3 className="font-semibold text-lg text-slate-800 mb-3">📋 Типичный рабочий день</h3>
            <ol className="list-decimal list-inside space-y-2 text-slate-600">
              <li>Работаешь в своём preview (например, Preview Rustam)</li>
              <li>Делаешь изменения → коммитишь в терминале</li>
              <li>Нажимаешь <strong>«Отправить»</strong> чтобы сохранить на сервер</li>
              <li>Когда готово — нажимаешь <strong>«→ В staging»</strong></li>
              <li>Тестируешь на STAGING</li>
              <li>Если всё ОК — на PROD нажимаешь <strong>«Деплой ← staging»</strong></li>
            </ol>
          </section>

          {/* Статусы */}
          <section>
            <h3 className="font-semibold text-lg text-slate-800 mb-3">🚦 Что означают статусы</h3>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div className="flex items-center gap-2">
                <span className="bg-green-100 text-green-700 px-2 py-0.5 rounded-full text-xs">работает</span>
                <span>— всё ОК</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="bg-red-100 text-red-700 px-2 py-0.5 rounded-full text-xs">ошибка</span>
                <span>— нужен перезапуск</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-green-600 text-xs">✓ Синхронизирован</span>
                <span>— всё актуально</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-yellow-600 text-xs">N незакоммичено</span>
                <span>— есть несохранённые изменения</span>
              </div>
            </div>
          </section>

          {/* Предупреждение */}
          <section className="bg-amber-50 rounded-lg p-4">
            <h3 className="font-semibold text-amber-800 mb-2">⚠️ Важно помнить</h3>
            <ul className="list-disc list-inside space-y-1 text-amber-700 text-sm">
              <li>Деплой в PROD требует подтверждения</li>
              <li>Перед деплоем проверь что staging работает</li>
              <li>Если есть незакоммиченные изменения — сначала закоммить их</li>
            </ul>
          </section>
        </div>

        <div className="sticky bottom-0 bg-white border-t border-slate-200 px-6 py-4">
          <button
            onClick={onClose}
            className="w-full py-2 bg-slate-800 text-white rounded-lg font-medium hover:bg-slate-900"
          >
            Понятно
          </button>
        </div>
      </div>
    </div>
  )
}

// Модальное окно для просмотра различий с main
function DiffModal({
  repo,
  onClose
}: {
  repo: Repo
  onClose: () => void
}) {
  if (!repo.diff_with_main || !repo.diff_with_main.files || repo.diff_with_main.files.length === 0) {
    return null
  }

  const getStatusColor = (status: string) => {
    if (status.startsWith('A')) return "text-green-600 bg-green-50"
    if (status.startsWith('D')) return "text-red-600 bg-red-50"
    if (status.startsWith('M')) return "text-blue-600 bg-blue-50"
    return "text-slate-600 bg-slate-50"
  }

  const getStatusLabel = (status: string) => {
    if (status.startsWith('A')) return "Добавлен"
    if (status.startsWith('D')) return "Удален"
    if (status.startsWith('M')) return "Изменен"
    return status
  }

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl max-w-3xl w-full max-h-[90vh] overflow-hidden flex flex-col">
        <div className="sticky top-0 bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between">
          <div>
            <h2 className="text-xl font-bold text-slate-800">📋 Различия с main</h2>
            <p className="text-sm text-slate-500 mt-1">Репозиторий: {repo.name}</p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 text-2xl">&times;</button>
        </div>

        <div className="px-6 py-4 overflow-y-auto flex-1">
          {repo.diff_with_main.stat && (
            <div className="mb-4 p-3 bg-slate-50 rounded-lg">
              <div className="text-sm font-medium text-slate-700">Статистика изменений:</div>
              <div className="text-xs text-slate-600 font-mono mt-1">{repo.diff_with_main.stat}</div>
            </div>
          )}

          <div className="mb-4">
            <div className="text-sm font-medium text-slate-700 mb-2">
              Изменено файлов: <span className="font-bold">{repo.diff_with_main.files_count}</span>
            </div>
            {repo.diff_with_main.files_in_preview !== undefined && repo.diff_with_main.files_in_main !== undefined && (
              <div className="flex gap-4 text-xs">
                <div className="px-2 py-1 bg-blue-50 text-blue-700 rounded">
                  В {repo.name}: <span className="font-bold">{repo.diff_with_main.files_in_preview}</span>
                </div>
                <div className="px-2 py-1 bg-amber-50 text-amber-700 rounded">
                  В main: <span className="font-bold">{repo.diff_with_main.files_in_main}</span>
                </div>
              </div>
            )}
          </div>

          <div className="space-y-3">
            {/* Файлы, измененные в preview */}
            {repo.diff_with_main.files.filter(f => f.source === "preview").length > 0 && (
              <div>
                <div className="text-xs font-semibold text-blue-700 mb-2 px-2">
                  📝 Изменено в {repo.name} (новые/измененные файлы в preview):
                </div>
                <div className="space-y-1">
                  {repo.diff_with_main.files.filter(f => f.source === "preview").map((f, idx) => (
                    <div key={idx} className="flex items-center gap-3 p-2 hover:bg-blue-50 rounded-lg border-l-2 border-blue-300">
                      <span className={`px-2 py-1 rounded text-xs font-medium ${getStatusColor(f.status)}`}>
                        {getStatusLabel(f.status)}
                      </span>
                      <span className="flex-1 font-mono text-sm text-slate-800 break-all">{f.file}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Файлы, измененные в main */}
            {repo.diff_with_main.files.filter(f => f.source === "main").length > 0 && (
              <div>
                <div className="text-xs font-semibold text-amber-700 mb-2 px-2">
                  ⚠️ Изменено в main (новые/измененные файлы в проде, которых нет в preview):
                </div>
                <div className="space-y-1">
                  {repo.diff_with_main.files.filter(f => f.source === "main").map((f, idx) => (
                    <div key={idx} className="flex items-center gap-3 p-2 hover:bg-amber-50 rounded-lg border-l-2 border-amber-300">
                      <span className={`px-2 py-1 rounded text-xs font-medium ${getStatusColor(f.status)}`}>
                        {getStatusLabel(f.status)}
                      </span>
                      <span className="flex-1 font-mono text-sm text-slate-800 break-all">{f.file}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="sticky bottom-0 bg-white border-t border-slate-200 px-6 py-4">
          <button
            onClick={onClose}
            className="w-full py-2 bg-slate-800 text-white rounded-lg font-medium hover:bg-slate-900"
          >
            Закрыть
          </button>
        </div>
      </div>
    </div>
  )
}

// Модальное окно различий со staging
function DiffStagingModal({
  repo,
  onClose
}: {
  repo: Repo
  onClose: () => void
}) {
  if (!repo.diff_with_staging || !repo.diff_with_staging.files || repo.diff_with_staging.files.length === 0) {
    return null
  }

  const getStatusColor = (status: string) => {
    if (status.startsWith('A')) return "text-green-600 bg-green-50"
    if (status.startsWith('D')) return "text-red-600 bg-red-50"
    if (status.startsWith('M')) return "text-blue-600 bg-blue-50"
    return "text-slate-600 bg-slate-50"
  }

  const getStatusLabel = (status: string) => {
    if (status.startsWith('A')) return "Добавлен"
    if (status.startsWith('D')) return "Удален"
    if (status.startsWith('M')) return "Изменен"
    return status
  }

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl max-w-3xl w-full max-h-[90vh] overflow-hidden flex flex-col">
        <div className="sticky top-0 bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between">
          <div>
            <h2 className="text-xl font-bold text-slate-800">📋 Различия со staging</h2>
            <p className="text-sm text-slate-500 mt-1">Репозиторий: {repo.name}</p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 text-2xl">&times;</button>
        </div>

        <div className="px-6 py-4 overflow-y-auto flex-1">
          <div className="mb-4">
            <div className="text-sm font-medium text-slate-700 mb-2">
              Изменено файлов: <span className="font-bold">{repo.diff_with_staging.files_count}</span>
            </div>
            {repo.diff_with_staging.files_in_preview !== undefined && repo.diff_with_staging.files_in_staging !== undefined && (
              <div className="flex gap-4 text-xs">
                <div className="px-2 py-1 bg-blue-50 text-blue-700 rounded">
                  В {repo.name}: <span className="font-bold">{repo.diff_with_staging.files_in_preview}</span>
                </div>
                <div className="px-2 py-1 bg-amber-50 text-amber-700 rounded">
                  В staging: <span className="font-bold">{repo.diff_with_staging.files_in_staging}</span>
                </div>
              </div>
            )}
          </div>

          <div className="space-y-3">
            {/* Файлы, измененные в preview */}
            {repo.diff_with_staging.files.filter(f => f.source === "preview").length > 0 && (
              <div>
                <div className="text-xs font-semibold text-blue-700 mb-2 px-2">
                  📝 Изменено в {repo.name} (новые/измененные файлы в preview):
                </div>
                <div className="space-y-1">
                  {repo.diff_with_staging.files.filter(f => f.source === "preview").map((f, idx) => (
                    <div key={idx} className="flex items-center gap-3 p-2 hover:bg-blue-50 rounded-lg border-l-2 border-blue-300">
                      <span className={`px-2 py-1 rounded text-xs font-medium ${getStatusColor(f.status)}`}>
                        {getStatusLabel(f.status)}
                      </span>
                      <span className="flex-1 font-mono text-sm text-slate-800 break-all">{f.file}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Файлы, измененные в staging */}
            {repo.diff_with_staging.files.filter(f => f.source === "staging").length > 0 && (
              <div>
                <div className="text-xs font-semibold text-amber-700 mb-2 px-2">
                  ⚠️ Изменено в staging (новые/измененные файлы в staging, которых нет в preview):
                </div>
                <div className="space-y-1">
                  {repo.diff_with_staging.files.filter(f => f.source === "staging").map((f, idx) => (
                    <div key={idx} className="flex items-center gap-3 p-2 hover:bg-amber-50 rounded-lg border-l-2 border-amber-300">
                      <span className={`px-2 py-1 rounded text-xs font-medium ${getStatusColor(f.status)}`}>
                        {getStatusLabel(f.status)}
                      </span>
                      <span className="flex-1 font-mono text-sm text-slate-800 break-all">{f.file}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="sticky bottom-0 bg-white border-t border-slate-200 px-6 py-4">
          <button
            onClick={onClose}
            className="w-full py-2 bg-slate-800 text-white rounded-lg font-medium hover:bg-slate-900"
          >
            Закрыть
          </button>
        </div>
      </div>
    </div>
  )
}

// Модальное окно для коммита
function CommitModal({
  repo,
  onClose,
  onCommit
}: {
  repo: Repo
  onClose: () => void
  onCommit: (message: string) => void
}) {
  const [message, setMessage] = useState("")
  const [loading, setLoading] = useState(false)

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!message.trim()) return
    setLoading(true)
    onCommit(message.trim())
    // onClose будет вызван после успешного коммита
  }

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl p-6 max-w-md w-full">
        <h3 className="text-lg font-semibold text-slate-800 mb-4">
          💾 Закоммитить изменения
        </h3>
        <p className="text-sm text-slate-600 mb-2">
          Репозиторий: <strong>{repo.name}</strong>
        </p>
        {repo.uncommitted > 0 && (
          <p className="text-sm text-amber-600 mb-4">
            Будет закоммичено: <strong>{repo.uncommitted} файл(ов)</strong>
          </p>
        )}
        <form onSubmit={handleSubmit}>
          <div className="mb-4">
            <label className="block text-sm font-medium text-slate-700 mb-2">
              Сообщение коммита *
            </label>
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              rows={3}
              placeholder="Опишите что изменилось..."
              required
              autoFocus
            />
          </div>
          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg disabled:opacity-50"
            >
              Отмена
            </button>
            <button
              type="submit"
              disabled={loading || !message.trim()}
              className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
            >
              {loading ? "Коммит..." : "Закоммитить"}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

// Тип для diff
interface CommitDiff {
  current_commit: string
  target_commit: string
  commits_between: number
  files_changed: number
  files: Array<{ status: string; status_label: string; file: string }>
  stat: string
}

// Модальное окно для просмотра PM2 логов
function PM2LogsModal({
  repo,
  pm2Name,
  onClose,
  token
}: {
  repo: Repo
  pm2Name: string
  onClose: () => void
  token: string
}) {
  const [logs, setLogs] = useState<PM2Log[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [autoRefresh, setAutoRefresh] = useState(false)
  const [lines, setLines] = useState(100)
  const [filterLevel, setFilterLevel] = useState<string>("all")
  const logContainerRef = useRef<HTMLDivElement>(null)

  const fetchLogs = useCallback(async () => {
    try {
      setError(null)
      const res = await fetch(`${API_URL}/api/repos/${repo.key}/pm2-logs/${pm2Name}?lines=${lines}`, {
        headers: { Authorization: `Bearer ${token}` }
      })
      const data = await res.json()

      if (data.success && data.logs) {
        setLogs(data.logs)
        // Автопрокрутка вниз при новых логах
        setTimeout(() => {
          if (logContainerRef.current) {
            logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight
          }
        }, 100)
      } else {
        setError(data.error || "Не удалось загрузить логи")
      }
    } catch (err) {
      setError("Ошибка подключения к серверу")
      console.error("Ошибка загрузки логов:", err)
    } finally {
      setLoading(false)
    }
  }, [repo.key, pm2Name, lines, token])

  useEffect(() => {
    fetchLogs()
  }, [fetchLogs])

  // Автообновление логов
  useEffect(() => {
    if (!autoRefresh) return

    const interval = setInterval(() => {
      fetchLogs()
    }, 3000) // Обновляем каждые 3 секунды

    return () => clearInterval(interval)
  }, [autoRefresh, fetchLogs])

  const getLogColor = (level: string) => {
    switch (level) {
      case "error":
        return "text-red-600 bg-red-50 border-red-200"
      case "warn":
        return "text-yellow-600 bg-yellow-50 border-yellow-200"
      case "debug":
        return "text-blue-600 bg-blue-50 border-blue-200"
      default:
        return "text-slate-700 bg-slate-50 border-slate-200"
    }
  }

  // Функция для форматирования сообщения лога
  const formatLogMessage = (message: string) => {
    // Пытаемся найти и отформатировать JSON в сообщении
    try {
      // Ищем JSON объекты в сообщении
      const jsonRegex = /(\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\})/g
      let formatted = message
      let match

      while ((match = jsonRegex.exec(message)) !== null) {
        try {
          const jsonObj = JSON.parse(match[1])
          const formattedJson = JSON.stringify(jsonObj, null, 2)
          formatted = formatted.replace(match[1], formattedJson)
        } catch {
          // Если не JSON, оставляем как есть
        }
      }

      // Если всё сообщение - это JSON
      try {
        const jsonObj = JSON.parse(message.trim())
        return JSON.stringify(jsonObj, null, 2)
      } catch {
        return formatted
      }
    } catch {
      return message
    }
  }

  // Проверяем, является ли сообщение JSON
  const isJSON = (str: string): boolean => {
    try {
      JSON.parse(str.trim())
      return true
    } catch {
      return false
    }
  }

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-5xl max-h-[90vh] flex flex-col">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-lg font-semibold text-slate-800">
              📋 PM2 Логи: {pm2Name}
            </h3>
            <p className="text-sm text-slate-500 mt-1">
              Репозиторий: {repo.name}
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 text-2xl"
          >
            ×
          </button>
        </div>

        <div className="px-6 py-4 border-b border-slate-200 flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <label className="text-sm text-slate-600">Строк:</label>
            <select
              value={lines}
              onChange={(e) => {
                setLines(Number(e.target.value))
                setLoading(true)
              }}
              className="px-3 py-1 border border-slate-300 rounded text-sm"
            >
              <option value={50}>50</option>
              <option value={100}>100</option>
              <option value={200}>200</option>
              <option value={500}>500</option>
            </select>
          </div>

          <button
            onClick={() => {
              setLoading(true)
              fetchLogs()
            }}
            disabled={loading}
            className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
          >
            {loading ? "Загрузка..." : "🔄 Обновить"}
          </button>

          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              className="w-4 h-4"
            />
            <span className="text-sm text-slate-600">Автообновление (3 сек)</span>
          </label>

          <div className="flex items-center gap-2">
            <label className="text-sm text-slate-600">Фильтр:</label>
            <select
              value={filterLevel}
              onChange={(e) => setFilterLevel(e.target.value)}
              className="px-3 py-1 border border-slate-300 rounded text-sm"
            >
              <option value="all">Все</option>
              <option value="error">Только ошибки</option>
              <option value="warn">Предупреждения</option>
              <option value="info">Информация</option>
              <option value="debug">Отладка</option>
            </select>
          </div>
        </div>

        <div className="flex-1 overflow-hidden flex flex-col">
          {error && (
            <div className="px-6 py-3 bg-red-50 text-red-700 border-b border-red-200">
              {error}
            </div>
          )}

          <div
            ref={logContainerRef}
            className="flex-1 overflow-y-auto p-4 bg-slate-900 text-slate-100 font-mono text-xs"
          >
            {loading && logs.length === 0 ? (
              <div className="text-center text-slate-400 py-8">
                Загрузка логов...
              </div>
            ) : logs.length === 0 ? (
              <div className="text-center text-slate-400 py-8">
                Логи пусты
              </div>
            ) : (
              <div className="space-y-2">
                {logs
                  .filter(log => filterLevel === "all" || log.level === filterLevel)
                  .map((log, idx) => {
                    const formattedMessage = formatLogMessage(log.message)
                    const isJsonMessage = isJSON(log.message.trim())

                    return (
                      <div
                        key={idx}
                        className={`px-4 py-2 rounded-lg border-l-4 ${log.level === "error" ? "bg-red-900/20 border-red-500" :
                          log.level === "warn" ? "bg-yellow-900/20 border-yellow-500" :
                            log.level === "debug" ? "bg-blue-900/20 border-blue-500" :
                              "bg-slate-800/50 border-slate-600"
                          }`}
                      >
                        <div className="flex items-start gap-2 mb-1">
                          {log.timestamp && (
                            <span className="text-slate-500 text-xs whitespace-nowrap">{log.timestamp}</span>
                          )}
                          <span className={`font-semibold text-xs px-2 py-0.5 rounded ${log.level === "error" ? "bg-red-500/30 text-red-300" :
                            log.level === "warn" ? "bg-yellow-500/30 text-yellow-300" :
                              log.level === "debug" ? "bg-blue-500/30 text-blue-300" :
                                "bg-slate-700 text-slate-300"
                            }`}>
                            {log.level.toUpperCase()}
                          </span>
                          {log.process && log.process !== pm2Name && (
                            <span className="text-slate-500 text-xs">{log.process}</span>
                          )}
                        </div>
                        <div className={`mt-1 ${isJsonMessage ? "whitespace-pre-wrap" : "whitespace-pre-wrap break-words"
                          }`}>
                          {isJsonMessage ? (
                            <pre className="text-slate-200 text-xs leading-relaxed overflow-x-auto">
                              <code className="text-green-300">{formattedMessage}</code>
                            </pre>
                          ) : (
                            <div className="text-slate-200 text-xs leading-relaxed">
                              {formattedMessage.split('\n').map((line, lineIdx) => (
                                <div key={lineIdx} className="mb-0.5">
                                  {line || '\u00A0'}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    )
                  })}
              </div>
            )}
          </div>
        </div>

        <div className="px-6 py-4 border-t border-slate-200 flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-2 bg-slate-800 text-white rounded-lg hover:bg-slate-900"
          >
            Закрыть
          </button>
        </div>
      </div>
    </div>
  )
}

// Модальное окно для отката к коммиту
function ResetModal({
  repo,
  onClose,
  onReset,
  token
}: {
  repo: Repo
  onClose: () => void
  onReset: (commitHash: string) => void
  token: string
}) {
  const [commits, setCommits] = useState<Commit[]>([])
  const [loading, setLoading] = useState(true)
  const [selectedCommit, setSelectedCommit] = useState<string | null>(null)
  const [resetting, setResetting] = useState(false)
  const [step, setStep] = useState<"select" | "confirm">("select")
  const [diff, setDiff] = useState<CommitDiff | null>(null)
  const [loadingDiff, setLoadingDiff] = useState(false)

  useEffect(() => {
    const fetchCommits = async () => {
      try {
        const res = await fetch(`${API_URL}/api/repos/${repo.key}/commits?limit=20`, {
          headers: { Authorization: `Bearer ${token}` }
        })
        const data = await res.json()
        if (data.success && data.commits) {
          setCommits(data.commits)
        }
      } catch (error) {
        console.error("Ошибка загрузки коммитов:", error)
      } finally {
        setLoading(false)
      }
    }
    fetchCommits()
  }, [repo.key, token])

  const fetchDiff = async (commitHash: string) => {
    setLoadingDiff(true)
    try {
      const res = await fetch(`${API_URL}/api/repos/${repo.key}/commit-diff/${commitHash}`, {
        headers: { Authorization: `Bearer ${token}` }
      })
      const data = await res.json()
      if (data.success) {
        setDiff(data)
      }
    } catch (error) {
      console.error("Ошибка загрузки diff:", error)
    } finally {
      setLoadingDiff(false)
    }
  }

  const handleSelectCommit = async () => {
    if (!selectedCommit) return
    await fetchDiff(selectedCommit)
    setStep("confirm")
  }

  const handleReset = () => {
    if (!selectedCommit) return
    setResetting(true)
    onReset(selectedCommit)
  }

  const selectedCommitData = commits.find(c => c.hash === selectedCommit)

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl max-w-3xl w-full max-h-[85vh] overflow-hidden flex flex-col">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-lg font-semibold text-slate-800">
              {step === "select" ? "⏪ Выберите коммит для отката" : "⚠️ Подтверждение отката"}
            </h3>
            <p className="text-sm text-slate-500">{repo.name}</p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 text-2xl">&times;</button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {step === "select" ? (
            // ШАГ 1: Выбор коммита
            loading ? (
              <div className="flex items-center justify-center py-8">
                <svg className="animate-spin h-6 w-6 text-slate-400" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                </svg>
              </div>
            ) : commits.length === 0 ? (
              <div className="text-center py-8 text-slate-500">Коммиты не найдены</div>
            ) : (
              <div className="space-y-2">
                {commits.map((commit, idx) => (
                  <div
                    key={commit.hash}
                    onClick={() => idx !== 0 && setSelectedCommit(commit.hash)}
                    className={`p-3 rounded-lg border-2 transition-all ${idx === 0
                      ? "border-green-200 bg-green-50 cursor-default"
                      : selectedCommit === commit.hash
                        ? "border-blue-500 bg-blue-50 cursor-pointer"
                        : "border-slate-200 hover:border-slate-300 cursor-pointer"
                      }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <span className="font-mono text-sm bg-slate-100 px-2 py-0.5 rounded">
                          {commit.hash}
                        </span>
                        {idx === 0 && (
                          <span className="text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded">
                            текущий
                          </span>
                        )}
                        {selectedCommit === commit.hash && (
                          <span className="text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded">
                            выбран
                          </span>
                        )}
                      </div>
                      <span className="text-xs text-slate-400">{commit.date}</span>
                    </div>
                    <div className="mt-1 text-sm text-slate-700 truncate">{commit.message}</div>
                  </div>
                ))}
              </div>
            )
          ) : (
            // ШАГ 2: Подтверждение с показом изменений
            loadingDiff ? (
              <div className="flex items-center justify-center py-8">
                <svg className="animate-spin h-6 w-6 text-slate-400" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                </svg>
                <span className="ml-2 text-slate-500">Загрузка изменений...</span>
              </div>
            ) : diff && (
              <div className="space-y-4">
                {/* Информация о коммите */}
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-4">
                  <div className="flex items-center gap-2 text-amber-800 font-medium mb-2">
                    <span>⚠️</span>
                    <span>Вы уверены, что хотите откатиться?</span>
                  </div>
                  <div className="text-sm text-amber-700">
                    Откат к коммиту <span className="font-mono font-bold">{selectedCommit}</span>
                    {selectedCommitData && (
                      <span className="block mt-1 text-amber-600">"{selectedCommitData.message}"</span>
                    )}
                  </div>
                </div>

                {/* Статистика */}
                <div className="grid grid-cols-3 gap-3">
                  <div className="bg-slate-50 rounded-lg p-3 text-center">
                    <div className="text-2xl font-bold text-slate-700">{diff.commits_between}</div>
                    <div className="text-xs text-slate-500">коммитов будет отменено</div>
                  </div>
                  <div className="bg-slate-50 rounded-lg p-3 text-center">
                    <div className="text-2xl font-bold text-slate-700">{diff.files_changed}</div>
                    <div className="text-xs text-slate-500">файлов изменено</div>
                  </div>
                  <div className="bg-red-50 rounded-lg p-3 text-center">
                    <div className="text-2xl font-bold text-red-600">!</div>
                    <div className="text-xs text-red-500">необратимо</div>
                  </div>
                </div>

                {/* Список файлов */}
                {diff.files.length > 0 && (
                  <div>
                    <div className="text-sm font-medium text-slate-600 mb-2">
                      Файлы, которые будут изменены при откате:
                    </div>
                    <div className="bg-slate-900 rounded-lg p-3 max-h-48 overflow-y-auto">
                      {diff.files.map((file, idx) => (
                        <div key={idx} className="flex items-center gap-2 text-sm font-mono py-0.5">
                          <span className={`px-1.5 py-0.5 rounded text-xs font-bold ${file.status.startsWith("A") ? "bg-green-600 text-white" :
                            file.status.startsWith("D") ? "bg-red-600 text-white" :
                              file.status.startsWith("M") ? "bg-yellow-600 text-white" :
                                "bg-blue-600 text-white"
                            }`}>
                            {file.status[0]}
                          </span>
                          <span className="text-slate-300 truncate">{file.file}</span>
                        </div>
                      ))}
                      {diff.files_changed > 50 && (
                        <div className="text-slate-500 text-xs mt-2">
                          ...и ещё {diff.files_changed - 50} файлов
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Предупреждение */}
                <div className="bg-red-50 border border-red-200 rounded-lg p-4 text-sm text-red-700">
                  <strong>Внимание!</strong> Все незакоммиченные изменения будут потеряны.
                  Это действие нельзя отменить!
                </div>
              </div>
            )
          )}
        </div>

        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50">
          <div className="flex items-center justify-between">
            {step === "select" ? (
              <>
                <div className="text-sm text-slate-500">
                  Выберите коммит для отката
                </div>
                <div className="flex gap-3">
                  <button
                    onClick={onClose}
                    className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-200 rounded-lg"
                  >
                    Отмена
                  </button>
                  <button
                    onClick={handleSelectCommit}
                    disabled={!selectedCommit || selectedCommit === commits[0]?.hash}
                    className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
                  >
                    Далее →
                  </button>
                </div>
              </>
            ) : (
              <>
                <button
                  onClick={() => setStep("select")}
                  disabled={resetting}
                  className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-200 rounded-lg disabled:opacity-50"
                >
                  ← Назад
                </button>
                <div className="flex gap-3">
                  <button
                    onClick={onClose}
                    disabled={resetting}
                    className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-200 rounded-lg disabled:opacity-50"
                  >
                    Отмена
                  </button>
                  <button
                    onClick={handleReset}
                    disabled={resetting}
                    className="px-4 py-2 text-sm bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-50"
                  >
                    {resetting ? "Откат..." : "🔴 Да, откатиться!"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function UncommittedModal({
  repo,
  files,
  loading,
  error,
  onClose,
  onRefresh,
  onDiscardAll,
  onDiscardFile,
  token
}: {
  repo: Repo
  files: UncommittedFile[]
  loading: boolean
  error?: string | null
  onClose: () => void
  onRefresh: () => void
  onDiscardAll?: (includeUntracked: boolean) => Promise<void>
  onDiscardFile?: (filePath: string) => Promise<void>
  token?: string
}) {
  const [expanded, setExpanded] = useState<string | null>(null)
  const [discardingAll, setDiscardingAll] = useState(false)
  const [discardingFile, setDiscardingFile] = useState<string | null>(null)
  const [showDiscardAllConfirm, setShowDiscardAllConfirm] = useState(false)
  const [showDiscardFileConfirm, setShowDiscardFileConfirm] = useState<string | null>(null)

  const handleDiscardAll = async (includeUntracked: boolean) => {
    if (!onDiscardAll) return
    setDiscardingAll(true)
    try {
      await onDiscardAll(includeUntracked)
      onRefresh()
    } finally {
      setDiscardingAll(false)
      setShowDiscardAllConfirm(false)
    }
  }

  const handleDiscardFile = async (filePath: string) => {
    if (!onDiscardFile) return
    setDiscardingFile(filePath)
    try {
      await onDiscardFile(filePath)
      onRefresh()
    } finally {
      setDiscardingFile(null)
      setShowDiscardFileConfirm(null)
    }
  }

  const renderDiff = (text: string) => {
    const lines = text.split(/\r?\n/)
    return (
      <div className="border border-slate-200 rounded-lg overflow-hidden text-xs font-mono">
        {lines.map((line, idx) => {
          const first = line[0] || " "
          const content = (first === "+" || first === "-" || first === " ") ? line.slice(1) : line

          let bg = "bg-white text-slate-800"
          if (first === "+") bg = "bg-emerald-50 text-emerald-800"
          else if (first === "-") bg = "bg-rose-50 text-rose-800"
          else if (line.startsWith("@@")) bg = "bg-slate-100 text-slate-700 font-semibold"
          else if (line.startsWith("diff --") || line.startsWith("index ") || line.startsWith("--- ") || line.startsWith("+++ ")) {
            bg = "bg-slate-50 text-slate-500"
          }

          return (
            <div
              key={idx}
              className={`flex gap-2 px-3 py-1 border-b last:border-b-0 border-slate-200 ${bg}`}
            >
              <span className="w-3 text-center text-slate-400">
                {first === " " ? "" : first}
              </span>
              <span className="break-words">{content || "\u00A0"}</span>
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl max-w-4xl w-full max-h-[90vh] overflow-y-auto">
        <div className="sticky top-0 bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between">
          <div>
            <h3 className="text-lg font-semibold text-slate-800">Незакоммиченные изменения</h3>
            <p className="text-sm text-slate-500">Репозиторий: {repo.name}</p>
          </div>
          <div className="flex items-center gap-2">
            {onDiscardAll && files.length > 0 && (
              <button
                onClick={() => setShowDiscardAllConfirm(true)}
                className="px-3 py-1 text-sm bg-red-100 text-red-700 rounded-lg hover:bg-red-200"
                disabled={loading || discardingAll}
              >
                🗑️ Отменить все
              </button>
            )}
            <button
              onClick={onRefresh}
              className="px-3 py-1 text-sm bg-slate-100 text-slate-700 rounded-lg hover:bg-slate-200"
              disabled={loading}
            >
              {loading ? "Обновление..." : "Обновить"}
            </button>
            <button onClick={onClose} className="text-slate-400 hover:text-slate-600 text-2xl">&times;</button>
          </div>
        </div>

        {/* Диалог подтверждения отмены всех изменений */}
        {showDiscardAllConfirm && (
          <div className="mx-6 mb-4 bg-red-50 border border-red-200 rounded-lg p-4">
            <div className="text-red-800 font-semibold mb-2">⚠️ Отменить все изменения?</div>
            <p className="text-red-700 text-sm mb-3">
              Все незакоммиченные изменения будут безвозвратно удалены.
            </p>
            <div className="flex gap-2">
              <button
                onClick={() => handleDiscardAll(false)}
                disabled={discardingAll}
                className="px-3 py-1.5 text-sm bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-50"
              >
                {discardingAll ? "Отмена..." : "Отменить изменения"}
              </button>
              <button
                onClick={() => handleDiscardAll(true)}
                disabled={discardingAll}
                className="px-3 py-1.5 text-sm bg-red-700 text-white rounded-lg hover:bg-red-800 disabled:opacity-50"
              >
                {discardingAll ? "Отмена..." : "+ удалить новые файлы"}
              </button>
              <button
                onClick={() => setShowDiscardAllConfirm(false)}
                className="px-3 py-1.5 text-sm bg-slate-200 text-slate-700 rounded-lg hover:bg-slate-300"
              >
                Отмена
              </button>
            </div>
          </div>
        )}

        <div className="p-6 space-y-3">
          {error && (
            <div className="bg-red-50 text-red-700 px-4 py-2 rounded-lg text-sm flex items-center justify-between">
              <span>{error}</span>
              <button
                onClick={onRefresh}
                className="text-red-700 underline text-xs"
                disabled={loading}
              >
                Повторить
              </button>
            </div>
          )}

          {loading && (
            <div className="text-sm text-slate-600">Загрузка изменений...</div>
          )}

          {!loading && files.length === 0 && !error && (
            <div className="text-sm text-slate-600">Нет незакоммиченных изменений.</div>
          )}

          {files.map((file) => {
            const isOpen = expanded === file.file
            const isDiscarding = discardingFile === file.file
            const showConfirm = showDiscardFileConfirm === file.file
            return (
              <div key={file.file} className="border border-slate-200 rounded-lg">
                <div className="flex items-center justify-between px-4 py-3 hover:bg-slate-50">
                  <button
                    onClick={() => setExpanded(isOpen ? null : file.file)}
                    className="flex-1 flex items-center gap-3 text-left"
                  >
                    <span className={`px-2 py-0.5 rounded-full text-xs font-mono ${file.status === "??" ? "bg-green-100 text-green-700" :
                      file.status === "M" ? "bg-yellow-100 text-yellow-700" :
                        file.status === "D" ? "bg-red-100 text-red-700" :
                          file.status === "A" ? "bg-blue-100 text-blue-700" :
                            "bg-slate-100 text-slate-700"
                      }`}>
                      {file.status === "??" ? "NEW" : file.status || "?"}
                    </span>
                    <span className="font-medium text-slate-800 break-all">{file.file}</span>
                  </button>
                  <div className="flex items-center gap-2">
                    {onDiscardFile && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation()
                          setShowDiscardFileConfirm(file.file)
                        }}
                        className="px-2 py-1 text-xs bg-red-100 text-red-600 rounded hover:bg-red-200"
                        title="Отменить изменения в файле"
                      >
                        ✕
                      </button>
                    )}
                    <span className="text-slate-400 text-xl cursor-pointer" onClick={() => setExpanded(isOpen ? null : file.file)}>
                      {isOpen ? "▴" : "▾"}
                    </span>
                  </div>
                </div>

                {/* Подтверждение отмены изменений в файле */}
                {showConfirm && (
                  <div className="bg-red-50 border-t border-red-200 px-4 py-3">
                    <div className="text-red-800 text-sm mb-2">
                      Отменить изменения в <span className="font-mono font-bold">{file.file}</span>?
                    </div>
                    <div className="flex gap-2">
                      <button
                        onClick={() => handleDiscardFile(file.file)}
                        disabled={isDiscarding}
                        className="px-3 py-1 text-xs bg-red-600 text-white rounded hover:bg-red-700 disabled:opacity-50"
                      >
                        {isDiscarding ? "Отмена..." : "Да, отменить"}
                      </button>
                      <button
                        onClick={() => setShowDiscardFileConfirm(null)}
                        className="px-3 py-1 text-xs bg-slate-200 text-slate-700 rounded hover:bg-slate-300"
                      >
                        Нет
                      </button>
                    </div>
                  </div>
                )}

                {isOpen && !showConfirm && (
                  <div className="bg-slate-50 border-t border-slate-200 px-4 py-3">
                    {file.diff
                      ? renderDiff(file.diff)
                      : <div className="text-sm text-slate-600">Нет diff для отображения</div>}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

// Модальное окно для разрешения конфликтов merge
function ConflictModal({
  repo,
  files,
  oursLabel,
  theirsLabel,
  onClose,
  onResolve,
  onAbort
}: {
  repo: Repo
  files: ConflictFile[]
  oursLabel: string
  theirsLabel: string
  onClose: () => void
  onResolve: (choices: Array<{ file: string; side: "ours" | "theirs" }>) => Promise<void>
  onAbort: () => Promise<void>
}) {
  const [choices, setChoices] = useState<Record<string, "ours" | "theirs">>(() => {
    const initial: Record<string, "ours" | "theirs"> = {}
    files.forEach(f => { initial[f.file] = "theirs" })
    return initial
  })
  const [loading, setLoading] = useState(false)
  const [aborting, setAborting] = useState(false)
  const [expandedFiles, setExpandedFiles] = useState<Record<string, boolean>>(() => {
    // По умолчанию раскрываем первый файл
    const initial: Record<string, boolean> = {}
    if (files.length > 0) {
      initial[files[0].file] = true
    }
    return initial
  })
  const [viewMode, setViewMode] = useState<"blocks" | "full">("blocks")

  const setAll = (side: "ours" | "theirs") => {
    const next: Record<string, "ours" | "theirs"> = {}
    files.forEach(f => { next[f.file] = side })
    setChoices(next)
  }

  const toggleFile = (filePath: string) => {
    setExpandedFiles(prev => ({ ...prev, [filePath]: !prev[filePath] }))
  }

  const handleSubmit = async () => {
    setLoading(true)
    await onResolve(
      files.map(f => ({ file: f.file, side: choices[f.file] || "theirs" }))
    )
    setLoading(false)
  }

  const handleAbort = async () => {
    setAborting(true)
    await onAbort()
    setAborting(false)
  }

  // Подсветка синтаксиса для diff-like отображения
  const highlightLine = (line: string, type: "add" | "remove" | "context") => {
    const bgClass = type === "add" ? "bg-green-900/40" : type === "remove" ? "bg-red-900/40" : ""
    const textClass = type === "add" ? "text-green-300" : type === "remove" ? "text-red-300" : "text-slate-400"
    const prefix = type === "add" ? "+" : type === "remove" ? "-" : " "
    return (
      <div className={`${bgClass} ${textClass} px-2 font-mono text-[11px] leading-5`}>
        <span className="inline-block w-4 text-slate-500 select-none">{prefix}</span>
        {line}
      </div>
    )
  }

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl max-w-6xl w-full max-h-[95vh] overflow-hidden flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-gradient-to-r from-red-50 to-orange-50">
          <div>
            <h3 className="text-lg font-semibold text-slate-800">⚔️ Конфликты при merge</h3>
            <p className="text-sm text-slate-500">
              {repo.name} • {files.length} файл(ов) • {files.reduce((sum, f) => sum + (f.blocks_count || 0), 0)} конфликт(ов)
            </p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 text-2xl">&times;</button>
        </div>

        {/* Toolbar */}
        <div className="px-6 py-3 bg-slate-50 border-b border-slate-200 flex items-center gap-3 text-sm flex-wrap">
          <div className="flex items-center gap-2">
            <span className="px-2 py-1 bg-slate-200 text-slate-700 rounded text-xs font-medium">
              🏠 Наше: {oursLabel || "ours"}
            </span>
            <span className="text-slate-400">vs</span>
            <span className="px-2 py-1 bg-blue-100 text-blue-700 rounded text-xs font-medium">
              📥 Входящее: {theirsLabel || "theirs"}
            </span>
          </div>

          <div className="flex gap-1 ml-auto">
            <button
              onClick={() => setViewMode("blocks")}
              className={`px-3 py-1 text-xs rounded ${viewMode === "blocks" ? "bg-slate-700 text-white" : "bg-slate-200 text-slate-600 hover:bg-slate-300"}`}
            >
              Конфликты
            </button>
            <button
              onClick={() => setViewMode("full")}
              className={`px-3 py-1 text-xs rounded ${viewMode === "full" ? "bg-slate-700 text-white" : "bg-slate-200 text-slate-600 hover:bg-slate-300"}`}
            >
              Полные файлы
            </button>
          </div>

          <div className="flex gap-2">
            <button
              onClick={() => setAll("theirs")}
              className="px-3 py-1 text-xs bg-blue-600 text-white rounded hover:bg-blue-700"
            >
              Все → входящее
            </button>
            <button
              onClick={() => setAll("ours")}
              className="px-3 py-1 text-xs bg-slate-600 text-white rounded hover:bg-slate-700"
            >
              Все → наше
            </button>
          </div>
        </div>

        {/* Files list */}
        <div className="flex-1 overflow-y-auto">
          {files.map((file) => (
            <div key={file.file} className="border-b border-slate-200">
              {/* File header */}
              <div
                className="flex items-center justify-between px-4 py-3 bg-slate-50 hover:bg-slate-100 cursor-pointer"
                onClick={() => toggleFile(file.file)}
              >
                <div className="flex items-center gap-3">
                  <span className="text-lg">{expandedFiles[file.file] ? "▼" : "▶"}</span>
                  <span className="font-mono text-xs bg-amber-100 text-amber-800 px-2 py-0.5 rounded">{file.status}</span>
                  <span className="font-medium text-slate-800 break-all">{file.file}</span>
                  {file.blocks_count && file.blocks_count > 0 && (
                    <span className="text-xs bg-red-100 text-red-700 px-2 py-0.5 rounded-full">
                      {file.blocks_count} конфликт{file.blocks_count === 1 ? '' : file.blocks_count < 5 ? 'а' : 'ов'}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 text-xs" onClick={e => e.stopPropagation()}>
                  <label className="flex items-center gap-1.5 cursor-pointer px-3 py-1.5 rounded-lg border transition-all
                    ${(choices[file.file] || 'theirs') === 'theirs' ? 'border-blue-500 bg-blue-50' : 'border-slate-200 bg-white hover:bg-slate-50'}">
                    <input
                      type="radio"
                      name={`choice-${file.file}`}
                      checked={(choices[file.file] || "theirs") === "theirs"}
                      onChange={() => setChoices(prev => ({ ...prev, [file.file]: "theirs" }))}
                      className="accent-blue-600"
                    />
                    <span className="text-blue-700 font-medium">📥 Входящее</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer px-3 py-1.5 rounded-lg border transition-all
                    ${choices[file.file] === 'ours' ? 'border-slate-500 bg-slate-100' : 'border-slate-200 bg-white hover:bg-slate-50'}">
                    <input
                      type="radio"
                      name={`choice-${file.file}`}
                      checked={choices[file.file] === "ours"}
                      onChange={() => setChoices(prev => ({ ...prev, [file.file]: "ours" }))}
                      className="accent-slate-600"
                    />
                    <span className="text-slate-700 font-medium">🏠 Наше</span>
                  </label>
                </div>
              </div>

              {/* File content (expanded) */}
              {expandedFiles[file.file] && (
                <div className="bg-slate-900 border-t border-slate-700">
                  {viewMode === "blocks" && file.conflict_blocks && file.conflict_blocks.length > 0 ? (
                    /* Conflict blocks view */
                    <div className="divide-y divide-slate-700">
                      {file.conflict_blocks.map((block, idx) => (
                        <div key={idx} className="p-4">
                          <div className="flex items-center gap-2 mb-3">
                            <span className="text-xs bg-amber-500 text-white px-2 py-0.5 rounded font-medium">
                              Конфликт #{block.block_num}
                            </span>
                            <span className="text-xs text-slate-400">
                              строки {block.line_start}–{block.line_end}
                            </span>
                          </div>

                          {/* Context before */}
                          {block.context_before && (
                            <div className="mb-2 opacity-60">
                              {block.context_before.split('\n').map((line, i) => (
                                <div key={`ctx-before-${i}`} className="text-slate-500 px-2 font-mono text-[11px] leading-5">
                                  <span className="inline-block w-4 text-slate-600 select-none">.</span>
                                  {line}
                                </div>
                              ))}
                            </div>
                          )}

                          {/* Conflict content side by side */}
                          <div className="grid grid-cols-2 gap-3">
                            {/* Ours (removed) */}
                            <div className="rounded-lg overflow-hidden border border-red-800/50">
                              <div className="px-3 py-1.5 bg-red-900/30 border-b border-red-800/50 flex items-center justify-between">
                                <span className="text-xs font-medium text-red-300">
                                  🏠 Наше ({oursLabel}) — {block.ours_lines_count} строк
                                </span>
                              </div>
                              <div className="max-h-48 overflow-auto">
                                {block.ours.split('\n').map((line, i) => (
                                  <div key={`ours-${i}`}>{highlightLine(line, "remove")}</div>
                                ))}
                                {!block.ours && <div className="text-slate-500 italic px-3 py-2 text-xs">(пусто)</div>}
                              </div>
                            </div>

                            {/* Theirs (added) */}
                            <div className="rounded-lg overflow-hidden border border-green-800/50">
                              <div className="px-3 py-1.5 bg-green-900/30 border-b border-green-800/50 flex items-center justify-between">
                                <span className="text-xs font-medium text-green-300">
                                  📥 Входящее ({theirsLabel}) — {block.theirs_lines_count} строк
                                </span>
                              </div>
                              <div className="max-h-48 overflow-auto">
                                {block.theirs.split('\n').map((line, i) => (
                                  <div key={`theirs-${i}`}>{highlightLine(line, "add")}</div>
                                ))}
                                {!block.theirs && <div className="text-slate-500 italic px-3 py-2 text-xs">(пусто)</div>}
                              </div>
                            </div>
                          </div>

                          {/* Context after */}
                          {block.context_after && (
                            <div className="mt-2 opacity-60">
                              {block.context_after.split('\n').map((line, i) => (
                                <div key={`ctx-after-${i}`} className="text-slate-500 px-2 font-mono text-[11px] leading-5">
                                  <span className="inline-block w-4 text-slate-600 select-none">.</span>
                                  {line}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    /* Full file view */
                    <div className="grid md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-slate-700">
                      <div className="p-4">
                        <div className="text-xs font-semibold text-green-400 mb-2 flex items-center gap-2">
                          📥 Входящее ({theirsLabel || "theirs"})
                        </div>
                        <pre className="text-[11px] text-slate-100 overflow-auto max-h-80 whitespace-pre-wrap break-all bg-slate-800 rounded-lg p-3">
                          {file.theirs || "—"}
                        </pre>
                      </div>
                      <div className="p-4">
                        <div className="text-xs font-semibold text-red-400 mb-2 flex items-center gap-2">
                          🏠 Наше ({oursLabel || "ours"})
                        </div>
                        <pre className="text-[11px] text-slate-100 overflow-auto max-h-80 whitespace-pre-wrap break-all bg-slate-800 rounded-lg p-3">
                          {file.ours || "—"}
                        </pre>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-200 bg-white flex justify-between gap-3">
          <div className="flex gap-2">
            <button
              onClick={onClose}
              className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg"
              disabled={loading || aborting}
            >
              Закрыть
            </button>
            <button
              onClick={handleAbort}
              disabled={loading || aborting}
              className="px-4 py-2 text-sm bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-50"
            >
              {aborting ? "Отмена..." : "❌ Отменить merge"}
            </button>
          </div>
          <button
            onClick={handleSubmit}
            disabled={loading || aborting}
            className="px-5 py-2 text-sm bg-green-600 text-white rounded-lg hover:bg-green-700 disabled:opacity-50 font-medium"
          >
            {loading ? "Применение..." : "✅ Применить выбор и завершить merge"}
          </button>
        </div>
      </div>
    </div>
  )
}

// Карточка PROD (большая, наверху)
function ProdCard({
  repo,
  onAction,
  onRestartApi,
  onReset,
  actionLoading,
  token
}: {
  repo: Repo
  onAction: (action: string, repoKey: string, sourceBranch?: string, commitMessage?: string) => void
  onRestartApi: (apiName: "prod" | "staging") => void
  onReset: (repoKey: string, commitHash: string) => void
  actionLoading: string | null
  token: string
}) {
  const [showConfirm, setShowConfirm] = useState(false)
  const [showCommit, setShowCommit] = useState(false)
  const [showReset, setShowReset] = useState(false)
  const [showUncommitted, setShowUncommitted] = useState(false)
  const [showFrontendRestart, setShowFrontendRestart] = useState(false)
  const [showFrontendRebuild, setShowFrontendRebuild] = useState(false)
  const [showPM2Logs, setShowPM2Logs] = useState<{ repo: string; pm2Name: string } | null>(null)
  const [showForcePush, setShowForcePush] = useState(false)
  const [uncommittedLoading, setUncommittedLoading] = useState(false)
  const [uncommittedError, setUncommittedError] = useState<string | null>(null)
  const [uncommittedFiles, setUncommittedFiles] = useState<UncommittedFile[]>([])
  const isLoading = actionLoading === repo.key
  const isApiLoading = actionLoading === "api-prod"

  const loadUncommitted = useCallback(async () => {
    if (!token) {
      setUncommittedError("Нет токена")
      return
    }
    setUncommittedLoading(true)
    setUncommittedError(null)
    try {
      const res = await fetch(`${API_URL}/api/repos/${repo.key}/uncommitted`, {
        headers: { Authorization: `Bearer ${token}` }
      })
      const data = await res.json()
      if (data.success) {
        setUncommittedFiles(data.files || [])
      } else {
        setUncommittedError(data.error || "Не удалось получить изменения")
      }
    } catch {
      setUncommittedError("Ошибка сети")
    } finally {
      setUncommittedLoading(false)
    }
  }, [repo.key, token])

  return (
    <div className="bg-gradient-to-r from-green-50 to-emerald-50 rounded-xl border-2 border-green-200 p-5">
      <div className="flex items-start justify-between mb-4">
        <div>
          <div className="flex items-center gap-3">
            <span className="text-2xl">🟢</span>
            <div>
              <h2 className="text-xl font-bold text-green-800">PROD — Продакшен</h2>
              <p className="text-sm text-green-600">Рабочая версия для пользователей</p>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {repo.http_status && <StatusBadge status={repo.http_status} />}
          {repo.pm2.map((p, i) => (
            <div key={i} className="flex items-center gap-1">
              <StatusBadge status={p.status} />
              <button
                onClick={() => setShowPM2Logs({ repo: repo.key, pm2Name: p.name })}
                className="text-xs px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded border border-slate-300"
                title={`Просмотр логов ${p.name}`}
              >
                📋
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-4 mb-4">
        <div className="bg-white/60 rounded-lg p-3">
          <div className="text-xs text-slate-500 mb-1">Ветка</div>
          <div className="font-mono text-sm font-medium">{repo.branch}</div>
        </div>
        <div className="bg-white/60 rounded-lg p-3">
          <div className="text-xs text-slate-500 mb-1">Коммит</div>
          <div className="font-mono text-sm">{repo.commit_hash}</div>
        </div>
        <div className="bg-white/60 rounded-lg p-3">
          <div className="text-xs text-slate-500 mb-1">Статус</div>
          <div className="text-sm">
            {repo.synced ? (
              <span className="text-green-600">✓ Синхронизирован</span>
            ) : (
              <div className="flex items-center gap-2">
                <span className="text-orange-600">
                  {repo.ahead > 0 && repo.behind > 0 ? (
                    `↑${repo.ahead} ↓${repo.behind}`
                  ) : repo.ahead > 0 ? (
                    `↑${repo.ahead} впереди`
                  ) : repo.behind > 0 ? (
                    `↓${repo.behind} отстает`
                  ) : (
                    "Есть изменения"
                  )}
                </span>
                {(repo.ahead > 0 || repo.behind > 0) && (
                  <button
                    onClick={() => setShowForcePush(true)}
                    disabled={isLoading}
                    className="px-1.5 py-0.5 text-xs font-medium bg-red-500 text-white rounded hover:bg-red-600 disabled:opacity-50"
                    title="Force Push - перезаписать удалённую ветку"
                  >
                    ⚡
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 mb-3">
        <div className="text-xs text-slate-500 truncate flex-1" title={repo.last_commit}>
          {repo.last_commit}
        </div>
        {repo.uncommitted > 0 && (
          <button
            onClick={() => {
              setShowUncommitted(true)
              loadUncommitted()
            }}
            className="text-xs text-yellow-600 font-medium underline whitespace-nowrap"
          >
            {repo.uncommitted} незакоммичено
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          onClick={() => onAction("pull", repo.key)}
          disabled={isLoading}
          className="px-4 py-2 text-sm font-medium bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50"
        >
          Обновить
        </button>
        {repo.uncommitted > 0 && (
          <button
            onClick={() => setShowCommit(true)}
            disabled={isLoading}
            className="px-4 py-2 text-sm font-medium bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
          >
            💾 Закоммитить
          </button>
        )}
        <button
          onClick={() => onAction("push", repo.key)}
          disabled={isLoading}
          className="px-4 py-2 text-sm font-medium bg-purple-600 text-white rounded-lg hover:bg-purple-700 disabled:opacity-50"
        >
          Отправить
        </button>
        <button
          onClick={() => setShowFrontendRestart(true)}
          disabled={isLoading}
          className="px-4 py-2 text-sm font-medium bg-blue-50 border border-blue-300 text-blue-700 rounded-lg hover:bg-blue-100 disabled:opacity-50"
          title="Перезапустить фронтенд"
        >
          🔄 Фронт
        </button>
        <button
          onClick={() => onRestartApi("prod")}
          disabled={isApiLoading}
          className="px-4 py-2 text-sm font-medium bg-orange-500 text-white rounded-lg hover:bg-orange-600 disabled:opacity-50"
        >
          🔄 API
        </button>
        <button
          onClick={() => setShowFrontendRebuild(true)}
          disabled={isLoading}
          className="px-4 py-2 text-sm font-medium bg-amber-50 border border-amber-300 text-amber-700 rounded-lg hover:bg-amber-100 disabled:opacity-50"
          title="Пересобрать фронтенд"
        >
          🔨 Фронт
        </button>
        <button
          onClick={() => setShowReset(true)}
          disabled={isLoading}
          className="px-4 py-2 text-sm font-medium bg-slate-600 text-white rounded-lg hover:bg-slate-700 disabled:opacity-50"
        >
          ⏪ Откат
        </button>
        <button
          onClick={() => setShowConfirm(true)}
          disabled={isLoading}
          className="px-4 py-2 text-sm font-medium bg-green-600 text-white rounded-lg hover:bg-green-700 disabled:opacity-50"
        >
          🚀 Деплой ← staging
        </button>
      </div>

      {(isLoading || isApiLoading) && (
        <div className="mt-3 text-sm text-slate-500 flex items-center gap-2">
          <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
          </svg>
          Выполняется...
        </div>
      )}

      {/* Модальное окно отката */}
      {showReset && (
        <ResetModal
          repo={repo}
          token={token}
          onClose={() => setShowReset(false)}
          onReset={(commitHash) => {
            setShowReset(false)
            onReset(repo.key, commitHash)
          }}
        />
      )}

      {/* Незакоммиченные изменения */}
      {showUncommitted && (
        <UncommittedModal
          repo={repo}
          files={uncommittedFiles}
          loading={uncommittedLoading}
          error={uncommittedError}
          onClose={() => setShowUncommitted(false)}
          onRefresh={loadUncommitted}
          token={token}
          onDiscardAll={async (includeUntracked) => {
            const res = await fetch(`${API_URL}/api/repos/${repo.key}/discard-all`, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json"
              },
              body: JSON.stringify({ include_untracked: includeUntracked })
            })
            const data = await res.json()
            if (!data.success) {
              throw new Error(data.error || "Ошибка при отмене изменений")
            }
          }}
          onDiscardFile={async (filePath) => {
            const res = await fetch(`${API_URL}/api/repos/${repo.key}/discard-file`, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json"
              },
              body: JSON.stringify({ file_path: filePath })
            })
            const data = await res.json()
            if (!data.success) {
              throw new Error(data.error || "Ошибка при отмене изменений файла")
            }
          }}
        />
      )}

      {/* Модальное окно перезапуска фронтенда */}
      {showFrontendRestart && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl p-6 max-w-md mx-4">
            <h3 className="text-lg font-semibold text-slate-800 mb-4">
              🔄 Перезапустить фронтенд
            </h3>
            <p className="text-slate-600 mb-4">
              Выберите способ перезапуска:
            </p>
            <div className="space-y-2 mb-4">
              <button
                onClick={() => {
                  setShowFrontendRestart(false)
                  onAction("restart-frontend", repo.key)
                }}
                disabled={isLoading}
                className="w-full px-4 py-3 text-left text-sm font-medium bg-blue-50 border border-blue-300 text-blue-700 rounded-lg hover:bg-blue-100 disabled:opacity-50"
              >
                <div className="font-semibold">Обычный перезапуск</div>
                <div className="text-xs text-blue-600 mt-1">Просто перезапустить процесс</div>
              </button>
              <button
                onClick={() => {
                  setShowFrontendRestart(false)
                  onAction("restart-frontend-clean", repo.key)
                }}
                disabled={isLoading}
                className="w-full px-4 py-3 text-left text-sm font-medium bg-blue-100 border border-blue-400 text-blue-800 rounded-lg hover:bg-blue-200 disabled:opacity-50"
              >
                <div className="font-semibold">С очисткой кэша</div>
                <div className="text-xs text-blue-700 mt-1">Удалить .next и перезапустить</div>
              </button>
            </div>
            <div className="flex justify-end">
              <button
                onClick={() => setShowFrontendRestart(false)}
                className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg"
              >
                Отмена
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Модальное окно пересборки фронтенда */}
      {showFrontendRebuild && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl p-6 max-w-md mx-4">
            <h3 className="text-lg font-semibold text-slate-800 mb-4">
              🔨 Пересобрать фронтенд
            </h3>
            <p className="text-slate-600 mb-4">
              Выберите способ пересборки:
            </p>
            <div className="space-y-2 mb-4">
              <button
                onClick={() => {
                  setShowFrontendRebuild(false)
                  onAction("rebuild-frontend", repo.key)
                }}
                disabled={isLoading}
                className="w-full px-4 py-3 text-left text-sm font-medium bg-amber-50 border border-amber-300 text-amber-700 rounded-lg hover:bg-amber-100 disabled:opacity-50"
              >
                <div className="font-semibold">Обычная пересборка</div>
                <div className="text-xs text-amber-600 mt-1">npm run build + перезапуск</div>
              </button>
              <button
                onClick={() => {
                  setShowFrontendRebuild(false)
                  onAction("rebuild-frontend-clean", repo.key)
                }}
                disabled={isLoading}
                className="w-full px-4 py-3 text-left text-sm font-medium bg-amber-100 border border-amber-400 text-amber-800 rounded-lg hover:bg-amber-200 disabled:opacity-50"
              >
                <div className="font-semibold">С очисткой кэша</div>
                <div className="text-xs text-amber-700 mt-1">Удалить .next, собрать и перезапустить</div>
              </button>
            </div>
            <div className="flex justify-end">
              <button
                onClick={() => setShowFrontendRebuild(false)}
                className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg"
              >
                Отмена
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Модальное окно Force Push */}
      {showForcePush && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl p-6 max-w-md mx-4">
            <h3 className="text-lg font-semibold text-red-600 mb-2">
              ⚠️ Force Push
            </h3>
            <p className="text-slate-600 mb-4">
              Вы собираетесь <span className="font-bold text-red-600">перезаписать удалённую ветку</span> локальной версией.
            </p>
            <div className="bg-red-50 border border-red-200 rounded-lg p-3 mb-4 text-sm">
              <div className="font-semibold text-red-800 mb-1">Это действие:</div>
              <ul className="text-red-700 list-disc list-inside space-y-1">
                <li>Удалит коммиты на удалённом репозитории</li>
                <li>Перезапишет историю ветки</li>
                <li>Может повлиять на других разработчиков</li>
              </ul>
            </div>
            <div className="flex justify-end gap-3">
              <button
                onClick={() => setShowForcePush(false)}
                className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg"
              >
                Отмена
              </button>
              <button
                onClick={() => {
                  setShowForcePush(false)
                  onAction("force-push", repo.key)
                }}
                disabled={isLoading}
                className="px-4 py-2 text-sm font-medium bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-50"
              >
                ⚡ Подтвердить Force Push
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Диалог подтверждения */}
      {showConfirm && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl p-6 max-w-md mx-4">
            <h3 className="text-lg font-semibold text-slate-800 mb-2">
              🚀 Подтверждение деплоя
            </h3>
            <p className="text-slate-600 mb-4">
              Вы собираетесь выкатить изменения из staging в PROD.
              <span className="block mt-2 text-red-600 font-medium">Это повлияет на рабочую версию!</span>
            </p>
            <div className="flex justify-end gap-3">
              <button
                onClick={() => setShowConfirm(false)}
                className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg"
              >
                Отмена
              </button>
              <button
                onClick={() => {
                  setShowConfirm(false)
                  onAction("deploy", repo.key, "staging")
                }}
                className="px-4 py-2 text-sm bg-green-600 text-white rounded-lg hover:bg-green-700"
              >
                Да, выкатить
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Модальное окно коммита */}
      {showCommit && (
        <CommitModal
          repo={repo}
          onClose={() => setShowCommit(false)}
          onCommit={(message) => {
            setShowCommit(false)
            onAction("commit", repo.key, undefined, message)
          }}
        />
      )}

      {/* Модальное окно PM2 логов */}
      {showPM2Logs && showPM2Logs.repo === repo.key && (
        <PM2LogsModal
          repo={repo}
          pm2Name={showPM2Logs.pm2Name}
          token={token}
          onClose={() => setShowPM2Logs(null)}
        />
      )}
    </div>
  )
}

// Карточка STAGING
function StagingCard({
  repo,
  onAction,
  onRestartApi,
  onReset,
  actionLoading,
  token
}: {
  repo: Repo
  onAction: (action: string, repoKey: string, sourceBranch?: string, commitMessage?: string) => void
  onRestartApi: (apiName: "prod" | "staging") => void
  onReset: (repoKey: string, commitHash: string) => void
  actionLoading: string | null
  token: string
}) {
  const [showCommit, setShowCommit] = useState(false)
  const [showDiff, setShowDiff] = useState(false)
  const [showReset, setShowReset] = useState(false)
  const [showUncommitted, setShowUncommitted] = useState(false)
  const [showFrontendRestart, setShowFrontendRestart] = useState(false)
  const [showFrontendRebuild, setShowFrontendRebuild] = useState(false)
  const [showPM2Logs, setShowPM2Logs] = useState<{ repo: string; pm2Name: string } | null>(null)
  const [showForcePush, setShowForcePush] = useState(false)
  const [uncommittedLoading, setUncommittedLoading] = useState(false)
  const [uncommittedError, setUncommittedError] = useState<string | null>(null)
  const [uncommittedFiles, setUncommittedFiles] = useState<UncommittedFile[]>([])
  const isLoading = actionLoading === repo.key
  const isApiLoading = actionLoading === "api-staging"

  const loadUncommitted = useCallback(async () => {
    if (!token) {
      setUncommittedError("Нет токена")
      return
    }
    setUncommittedLoading(true)
    setUncommittedError(null)
    try {
      const res = await fetch(`${API_URL}/api/repos/${repo.key}/uncommitted`, {
        headers: { Authorization: `Bearer ${token}` }
      })
      const data = await res.json()
      if (data.success) {
        setUncommittedFiles(data.files || [])
      } else {
        setUncommittedError(data.error || "Не удалось получить изменения")
      }
    } catch {
      setUncommittedError("Ошибка сети")
    } finally {
      setUncommittedLoading(false)
    }
  }, [repo.key, token])

  return (
    <div className="bg-gradient-to-r from-amber-50 to-yellow-50 rounded-xl border-2 border-amber-200 p-5">
      <div className="flex items-start justify-between mb-4">
        <div>
          <div className="flex items-center gap-3">
            <span className="text-2xl">🟡</span>
            <div>
              <h2 className="text-xl font-bold text-amber-800">STAGING — Тестовая версия</h2>
              <p className="text-sm text-amber-600">Для проверки перед деплоем</p>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {repo.http_status && <StatusBadge status={repo.http_status} />}
          {repo.pm2.map((p, i) => (
            <div key={i} className="flex items-center gap-1">
              <StatusBadge status={p.status} />
              <button
                onClick={() => setShowPM2Logs({ repo: repo.key, pm2Name: p.name })}
                className="text-xs px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded border border-slate-300"
                title={`Просмотр логов ${p.name}`}
              >
                📋
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-4 mb-4">
        <div className="bg-white/60 rounded-lg p-3">
          <div className="text-xs text-slate-500 mb-1">Ветка</div>
          <div className="font-mono text-sm font-medium">{repo.branch}</div>
        </div>
        <div className="bg-white/60 rounded-lg p-3">
          <div className="text-xs text-slate-500 mb-1">Коммит</div>
          <div className="font-mono text-sm">{repo.commit_hash}</div>
        </div>
        <div className="bg-white/60 rounded-lg p-3">
          <div className="text-xs text-slate-500 mb-1">Статус</div>
          <div className="text-sm">
            {repo.synced ? (
              <span className="text-green-600">✓ Синхронизирован</span>
            ) : (
              <div className="flex items-center gap-2">
                <span className="text-orange-600">
                  {repo.ahead > 0 && repo.behind > 0 ? (
                    `↑${repo.ahead} ↓${repo.behind}`
                  ) : repo.ahead > 0 ? (
                    `↑${repo.ahead} впереди`
                  ) : repo.behind > 0 ? (
                    `↓${repo.behind} отстает`
                  ) : (
                    "Есть изменения"
                  )}
                </span>
                {(repo.ahead > 0 || repo.behind > 0) && (
                  <button
                    onClick={() => setShowForcePush(true)}
                    disabled={isLoading}
                    className="px-1.5 py-0.5 text-xs font-medium bg-red-500 text-white rounded hover:bg-red-600 disabled:opacity-50"
                    title="Force Push - перезаписать удалённую ветку"
                  >
                    ⚡
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 mb-3">
        <div className="text-xs text-slate-500 truncate flex-1" title={repo.last_commit}>
          {repo.last_commit}
        </div>
        {repo.uncommitted > 0 && (
          <button
            onClick={() => {
              setShowUncommitted(true)
              loadUncommitted()
            }}
            className="text-xs text-yellow-600 font-medium underline whitespace-nowrap"
          >
            {repo.uncommitted} незакоммичено
          </button>
        )}
      </div>

      {/* Статус синхронизации с main */}
      {repo.synced_with_main !== undefined && (
        <div className="text-xs mb-3 px-2 py-1 bg-slate-50 rounded">
          {repo.synced_with_main || (repo.diff_with_main && repo.diff_with_main.files_count === 0) ? (
            <span className="text-green-600">✓ Синхронизирован с main</span>
          ) : (
            <div className="flex items-center justify-between">
              <div className="text-orange-600">
                {repo.diff_with_main && repo.diff_with_main.files_count && repo.diff_with_main.files_count > 0 ? (
                  <span className="font-medium">{repo.diff_with_main.files_count} файл(ов) изменено</span>
                ) : (
                  <span>Есть различия с main</span>
                )}
              </div>
              {repo.diff_with_main && repo.diff_with_main.files_count && repo.diff_with_main.files_count > 0 && (
                <button
                  onClick={() => setShowDiff(true)}
                  className="text-xs px-2 py-1 bg-blue-600 text-white rounded hover:bg-blue-700"
                >
                  Посмотреть различия
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          onClick={() => onAction("pull", repo.key)}
          disabled={isLoading}
          className="px-4 py-2 text-sm font-medium bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50"
        >
          Обновить
        </button>
        {repo.uncommitted > 0 && (
          <button
            onClick={() => setShowCommit(true)}
            disabled={isLoading}
            className="px-4 py-2 text-sm font-medium bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
          >
            💾 Закоммитить
          </button>
        )}
        <button
          onClick={() => onAction("push", repo.key)}
          disabled={isLoading}
          className="px-4 py-2 text-sm font-medium bg-purple-600 text-white rounded-lg hover:bg-purple-700 disabled:opacity-50"
        >
          Отправить
        </button>
        <button
          onClick={() => setShowFrontendRestart(true)}
          disabled={isLoading}
          className="px-4 py-2 text-sm font-medium bg-blue-50 border border-blue-300 text-blue-700 rounded-lg hover:bg-blue-100 disabled:opacity-50"
          title="Перезапустить фронтенд"
        >
          🔄 Фронт
        </button>
        <button
          onClick={() => onRestartApi("staging")}
          disabled={isApiLoading}
          className="px-4 py-2 text-sm font-medium bg-orange-500 text-white rounded-lg hover:bg-orange-600 disabled:opacity-50"
        >
          🔄 API
        </button>
        <button
          onClick={() => setShowFrontendRebuild(true)}
          disabled={isLoading}
          className="px-4 py-2 text-sm font-medium bg-amber-50 border border-amber-300 text-amber-700 rounded-lg hover:bg-amber-100 disabled:opacity-50"
          title="Пересобрать фронтенд"
        >
          🔨 Фронт
        </button>
        <button
          onClick={() => setShowReset(true)}
          disabled={isLoading}
          className="px-4 py-2 text-sm font-medium bg-slate-600 text-white rounded-lg hover:bg-slate-700 disabled:opacity-50"
        >
          ⏪ Откат
        </button>
        <button
          onClick={() => onAction("merge", repo.key, "main")}
          disabled={isLoading}
          className="px-4 py-2 text-sm font-medium bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
        >
          ← Слить main
        </button>
      </div>

      {(isLoading || isApiLoading) && (
        <div className="mt-3 text-sm text-slate-500 flex items-center gap-2">
          <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
          </svg>
          Выполняется...
        </div>
      )}

      {/* Модальное окно коммита */}
      {showCommit && (
        <CommitModal
          repo={repo}
          onClose={() => setShowCommit(false)}
          onCommit={(message) => {
            setShowCommit(false)
            onAction("commit", repo.key, undefined, message)
          }}
        />
      )}

      {/* Незакоммиченные изменения */}
      {showUncommitted && (
        <UncommittedModal
          repo={repo}
          files={uncommittedFiles}
          loading={uncommittedLoading}
          error={uncommittedError}
          onClose={() => setShowUncommitted(false)}
          onRefresh={loadUncommitted}
          token={token}
          onDiscardAll={async (includeUntracked) => {
            const res = await fetch(`${API_URL}/api/repos/${repo.key}/discard-all`, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json"
              },
              body: JSON.stringify({ include_untracked: includeUntracked })
            })
            const data = await res.json()
            if (!data.success) {
              throw new Error(data.error || "Ошибка при отмене изменений")
            }
          }}
          onDiscardFile={async (filePath) => {
            const res = await fetch(`${API_URL}/api/repos/${repo.key}/discard-file`, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json"
              },
              body: JSON.stringify({ file_path: filePath })
            })
            const data = await res.json()
            if (!data.success) {
              throw new Error(data.error || "Ошибка при отмене изменений файла")
            }
          }}
        />
      )}

      {/* Модальное окно отката */}
      {showReset && (
        <ResetModal
          repo={repo}
          token={token}
          onClose={() => setShowReset(false)}
          onReset={(commitHash) => {
            setShowReset(false)
            onReset(repo.key, commitHash)
          }}
        />
      )}

      {/* Модальное окно различий с main */}
      {showDiff && (
        <DiffModal
          repo={repo}
          onClose={() => setShowDiff(false)}
        />
      )}

      {/* Модальное окно перезапуска фронтенда */}
      {showFrontendRestart && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl p-6 max-w-md mx-4">
            <h3 className="text-lg font-semibold text-slate-800 mb-4">
              🔄 Перезапустить фронтенд
            </h3>
            <p className="text-slate-600 mb-4">
              Выберите способ перезапуска:
            </p>
            <div className="space-y-2 mb-4">
              <button
                onClick={() => {
                  setShowFrontendRestart(false)
                  onAction("restart-frontend", repo.key)
                }}
                disabled={isLoading}
                className="w-full px-4 py-3 text-left text-sm font-medium bg-blue-50 border border-blue-300 text-blue-700 rounded-lg hover:bg-blue-100 disabled:opacity-50"
              >
                <div className="font-semibold">Обычный перезапуск</div>
                <div className="text-xs text-blue-600 mt-1">Просто перезапустить процесс</div>
              </button>
              <button
                onClick={() => {
                  setShowFrontendRestart(false)
                  onAction("restart-frontend-clean", repo.key)
                }}
                disabled={isLoading}
                className="w-full px-4 py-3 text-left text-sm font-medium bg-blue-100 border border-blue-400 text-blue-800 rounded-lg hover:bg-blue-200 disabled:opacity-50"
              >
                <div className="font-semibold">С очисткой кэша</div>
                <div className="text-xs text-blue-700 mt-1">Удалить .next и перезапустить</div>
              </button>
            </div>
            <div className="flex justify-end">
              <button
                onClick={() => setShowFrontendRestart(false)}
                className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg"
              >
                Отмена
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Модальное окно пересборки фронтенда */}
      {showFrontendRebuild && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl p-6 max-w-md mx-4">
            <h3 className="text-lg font-semibold text-slate-800 mb-4">
              🔨 Пересобрать фронтенд
            </h3>
            <p className="text-slate-600 mb-4">
              Выберите способ пересборки:
            </p>
            <div className="space-y-2 mb-4">
              <button
                onClick={() => {
                  setShowFrontendRebuild(false)
                  onAction("rebuild-frontend", repo.key)
                }}
                disabled={isLoading}
                className="w-full px-4 py-3 text-left text-sm font-medium bg-amber-50 border border-amber-300 text-amber-700 rounded-lg hover:bg-amber-100 disabled:opacity-50"
              >
                <div className="font-semibold">Обычная пересборка</div>
                <div className="text-xs text-amber-600 mt-1">npm run build + перезапуск</div>
              </button>
              <button
                onClick={() => {
                  setShowFrontendRebuild(false)
                  onAction("rebuild-frontend-clean", repo.key)
                }}
                disabled={isLoading}
                className="w-full px-4 py-3 text-left text-sm font-medium bg-amber-100 border border-amber-400 text-amber-800 rounded-lg hover:bg-amber-200 disabled:opacity-50"
              >
                <div className="font-semibold">С очисткой кэша</div>
                <div className="text-xs text-amber-700 mt-1">Удалить .next, собрать и перезапустить</div>
              </button>
            </div>
            <div className="flex justify-end">
              <button
                onClick={() => setShowFrontendRebuild(false)}
                className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg"
              >
                Отмена
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Модальное окно Force Push */}
      {showForcePush && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl p-6 max-w-md mx-4">
            <h3 className="text-lg font-semibold text-red-600 mb-2">
              ⚠️ Force Push
            </h3>
            <p className="text-slate-600 mb-4">
              Вы собираетесь <span className="font-bold text-red-600">перезаписать удалённую ветку</span> локальной версией.
            </p>
            <div className="bg-red-50 border border-red-200 rounded-lg p-3 mb-4 text-sm">
              <div className="font-semibold text-red-800 mb-1">Это действие:</div>
              <ul className="text-red-700 list-disc list-inside space-y-1">
                <li>Удалит коммиты на удалённом репозитории</li>
                <li>Перезапишет историю ветки</li>
                <li>Может повлиять на других разработчиков</li>
              </ul>
            </div>
            <div className="flex justify-end gap-3">
              <button
                onClick={() => setShowForcePush(false)}
                className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg"
              >
                Отмена
              </button>
              <button
                onClick={() => {
                  setShowForcePush(false)
                  onAction("force-push", repo.key)
                }}
                disabled={isLoading}
                className="px-4 py-2 text-sm font-medium bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-50"
              >
                ⚡ Подтвердить Force Push
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// Карточка Preview (компактная)
function PreviewCard({
  repo,
  onAction,
  onReset,
  actionLoading,
  token
}: {
  repo: Repo
  onAction: (action: string, repoKey: string, sourceBranch?: string, commitMessage?: string) => void
  onReset: (repoKey: string, commitHash: string) => void
  actionLoading: string | null
  token: string
}) {
  const [showCommit, setShowCommit] = useState(false)
  const [showDiff, setShowDiff] = useState(false)
  const [showDiffStaging, setShowDiffStaging] = useState(false)
  const [showReset, setShowReset] = useState(false)
  const [showUncommitted, setShowUncommitted] = useState(false)
  const [showFrontendRestart, setShowFrontendRestart] = useState(false)
  const [showFrontendRebuild, setShowFrontendRebuild] = useState(false)
  const [showPM2Logs, setShowPM2Logs] = useState<{ repo: string; pm2Name: string } | null>(null)
  const [showForcePush, setShowForcePush] = useState(false)
  const [uncommittedLoading, setUncommittedLoading] = useState(false)
  const [uncommittedError, setUncommittedError] = useState<string | null>(null)
  const [uncommittedFiles, setUncommittedFiles] = useState<UncommittedFile[]>([])
  const isLoading = actionLoading === repo.key

  const loadUncommitted = useCallback(async () => {
    if (!token) {
      setUncommittedError("Нет токена")
      return
    }
    setUncommittedLoading(true)
    setUncommittedError(null)
    try {
      const res = await fetch(`${API_URL}/api/repos/${repo.key}/uncommitted`, {
        headers: { Authorization: `Bearer ${token}` }
      })
      const data = await res.json()
      if (data.success) {
        setUncommittedFiles(data.files || [])
      } else {
        setUncommittedError(data.error || "Не удалось получить изменения")
      }
    } catch {
      setUncommittedError("Ошибка сети")
    } finally {
      setUncommittedLoading(false)
    }
  }, [repo.key, token])

  const getEmoji = () => {
    if (repo.key === "admin") return "👤"
    if (repo.key === "rustam") return "👨‍💻"
    if (repo.key === "shahin") return "🧑‍💻"
    if (repo.key === "astemir") return "👨‍💼"
    return "📁"
  }

  const getBgColor = () => {
    if (repo.key === "admin") return "from-indigo-50 to-blue-50 border-indigo-200"
    if (repo.key === "rustam") return "from-pink-50 to-rose-50 border-pink-200"
    if (repo.key === "shahin") return "from-violet-50 to-purple-50 border-violet-200"
    if (repo.key === "astemir") return "from-teal-50 to-cyan-50 border-teal-200"
    return "from-slate-50 to-gray-50 border-slate-200"
  }

  return (
    <div className={`bg-gradient-to-r ${getBgColor()} rounded-xl border-2 p-4`}>
      <div className="flex items-start justify-between mb-3">
        <div className="flex items-center gap-2">
          <span className="text-xl">{getEmoji()}</span>
          <div>
            <h3 className="font-semibold text-slate-800">{repo.name}</h3>
            <p className="text-xs text-slate-500 font-mono">{repo.branch}</p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          {repo.http_status && <StatusBadge status={repo.http_status} />}
          {repo.pm2.map((p, i) => (
            <div key={i} className="flex items-center gap-1">
              <StatusBadge status={p.status} />
              <button
                onClick={() => setShowPM2Logs({ repo: repo.key, pm2Name: p.name })}
                className="text-xs px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded border border-slate-300"
                title={`Просмотр логов ${p.name}`}
              >
                📋
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="text-xs text-slate-500 mb-2">
        <span className="font-mono">{repo.commit_hash}</span>
        {repo.uncommitted > 0 && (
          <button
            onClick={() => {
              setShowUncommitted(true)
              loadUncommitted()
            }}
            className="ml-2 text-yellow-600 underline"
          >
            {repo.uncommitted} незакоммичено
          </button>
        )}
      </div>

      {/* Статус синхронизации с удаленным репозиторием */}
      <div className="text-xs mb-2 px-2 py-1 bg-white/60 rounded">
        {repo.synced ? (
          <span className="text-green-600">✓ Синхронизирован</span>
        ) : (
          <div className="flex items-center justify-between">
            <div className="text-orange-600">
              {repo.ahead > 0 && repo.behind > 0 ? (
                <span>↑{repo.ahead} ↓{repo.behind} расхождение</span>
              ) : repo.ahead > 0 ? (
                <span>↑{repo.ahead} впереди</span>
              ) : repo.behind > 0 ? (
                <span>↓{repo.behind} отстает</span>
              ) : (
                <span>Есть изменения</span>
              )}
            </div>
            {(repo.ahead > 0 || repo.behind > 0) && (
              <button
                onClick={() => setShowForcePush(true)}
                disabled={isLoading}
                className="ml-2 px-2 py-0.5 text-xs font-medium bg-red-500 text-white rounded hover:bg-red-600 disabled:opacity-50"
                title="Перезаписать удалённую ветку локальной версией"
              >
                ⚡ Force Push
              </button>
            )}
          </div>
        )}
      </div>

      {/* Статус синхронизации с main */}
      {repo.synced_with_main !== undefined && (
        <div className="text-xs mb-1 px-2 py-1 bg-white/60 rounded">
          {repo.synced_with_main || (repo.diff_with_main && repo.diff_with_main.files_count === 0) ? (
            <span className="text-green-600">✓ С main</span>
          ) : (
            <div className="flex items-center justify-between">
              <div className="text-orange-600">
                {repo.diff_with_main && repo.diff_with_main.files_count && repo.diff_with_main.files_count > 0 ? (
                  <span className="font-medium">{repo.diff_with_main.files_count} файл(ов) с main</span>
                ) : (
                  <span>Есть различия с main</span>
                )}
              </div>
              {repo.diff_with_main && repo.diff_with_main.files_count && repo.diff_with_main.files_count > 0 && (
                <button
                  onClick={() => setShowDiff(true)}
                  className="text-[10px] px-1.5 py-0.5 bg-blue-600 text-white rounded hover:bg-blue-700"
                >
                  Различия
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Статус синхронизации со staging */}
      {repo.synced_with_staging !== undefined && (
        <div className="text-xs mb-2 px-2 py-1 bg-white/60 rounded">
          {repo.synced_with_staging || (repo.diff_with_staging && repo.diff_with_staging.files_count === 0) ? (
            <span className="text-green-600">✓ Со staging</span>
          ) : (
            <div className="flex items-center justify-between">
              <div className="text-amber-600">
                {repo.diff_with_staging && repo.diff_with_staging.files_count && repo.diff_with_staging.files_count > 0 ? (
                  <span className="font-medium">{repo.diff_with_staging.files_count} файл(ов) со staging</span>
                ) : (
                  <span>Есть различия со staging</span>
                )}
              </div>
              {repo.diff_with_staging && repo.diff_with_staging.files_count && repo.diff_with_staging.files_count > 0 && (
                <button
                  onClick={() => setShowDiffStaging(true)}
                  className="text-[10px] px-1.5 py-0.5 bg-amber-600 text-white rounded hover:bg-amber-700"
                >
                  Различия
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        <button
          onClick={() => onAction("pull", repo.key)}
          disabled={isLoading}
          className="px-2.5 py-1 text-xs font-medium bg-white border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-50"
        >
          Обновить
        </button>
        {repo.uncommitted > 0 && (
          <button
            onClick={() => setShowCommit(true)}
            disabled={isLoading}
            className="px-2.5 py-1 text-xs font-medium bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-50"
          >
            💾 Коммит
          </button>
        )}
        <button
          onClick={() => onAction("push", repo.key)}
          disabled={isLoading}
          className="px-2.5 py-1 text-xs font-medium bg-purple-600 text-white rounded hover:bg-purple-700 disabled:opacity-50"
        >
          Отправить
        </button>
        <button
          onClick={() => setShowFrontendRestart(true)}
          disabled={isLoading}
          className="px-2.5 py-1 text-xs font-medium bg-blue-50 border border-blue-300 text-blue-700 rounded hover:bg-blue-100 disabled:opacity-50"
          title="Перезапустить фронтенд"
        >
          🔄 Фронт
        </button>
        <button
          onClick={() => onAction("merge", repo.key, "main")}
          disabled={isLoading}
          className="px-2.5 py-1 text-xs font-medium bg-indigo-600 text-white rounded hover:bg-indigo-700 disabled:opacity-50"
        >
          ← Синхр. с main
        </button>
        {(repo.key === "admin" || repo.key === "prod" || repo.key === "staging") && (
          <button
            onClick={() => setShowFrontendRebuild(true)}
            disabled={isLoading}
            className="px-2.5 py-1 text-xs font-medium bg-amber-50 border border-amber-300 text-amber-700 rounded hover:bg-amber-100 disabled:opacity-50"
            title="Пересобрать фронтенд"
          >
            🔨 Фронт
          </button>
        )}
        <button
          onClick={() => setShowReset(true)}
          disabled={isLoading}
          className="px-2.5 py-1 text-xs font-medium bg-slate-600 text-white rounded hover:bg-slate-700 disabled:opacity-50"
        >
          ⏪ Откат
        </button>
        <button
          onClick={() => onAction("merge_to_staging", repo.key)}
          disabled={isLoading}
          className="px-2.5 py-1 text-xs font-medium bg-cyan-600 text-white rounded hover:bg-cyan-700 disabled:opacity-50"
        >
          → В staging
        </button>
        <button
          onClick={() => onAction("merge_from_staging", repo.key)}
          disabled={isLoading}
          className="px-2.5 py-1 text-xs font-medium bg-teal-600 text-white rounded hover:bg-teal-700 disabled:opacity-50"
        >
          ← Из staging
        </button>
      </div>

      {isLoading && (
        <div className="mt-2 text-xs text-slate-500 flex items-center gap-2">
          <svg className="animate-spin h-3 w-3" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
          </svg>
          Выполняется...
        </div>
      )}

      {/* Модальное окно коммита */}
      {showCommit && (
        <CommitModal
          repo={repo}
          onClose={() => setShowCommit(false)}
          onCommit={(message) => {
            setShowCommit(false)
            onAction("commit", repo.key, undefined, message)
          }}
        />
      )}

      {/* Модальное окно PM2 логов */}
      {showPM2Logs && showPM2Logs.repo === repo.key && (
        <PM2LogsModal
          repo={repo}
          pm2Name={showPM2Logs.pm2Name}
          token={token}
          onClose={() => setShowPM2Logs(null)}
        />
      )}

      {/* Модальное окно различий со staging */}
      {showDiffStaging && (
        <DiffStagingModal
          repo={repo}
          onClose={() => setShowDiffStaging(false)}
        />
      )}

      {/* Незакоммиченные изменения */}
      {showUncommitted && (
        <UncommittedModal
          repo={repo}
          files={uncommittedFiles}
          loading={uncommittedLoading}
          error={uncommittedError}
          onClose={() => setShowUncommitted(false)}
          onRefresh={loadUncommitted}
          token={token}
          onDiscardAll={async (includeUntracked) => {
            const res = await fetch(`${API_URL}/api/repos/${repo.key}/discard-all`, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json"
              },
              body: JSON.stringify({ include_untracked: includeUntracked })
            })
            const data = await res.json()
            if (!data.success) {
              throw new Error(data.error || "Ошибка при отмене изменений")
            }
          }}
          onDiscardFile={async (filePath) => {
            const res = await fetch(`${API_URL}/api/repos/${repo.key}/discard-file`, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json"
              },
              body: JSON.stringify({ file_path: filePath })
            })
            const data = await res.json()
            if (!data.success) {
              throw new Error(data.error || "Ошибка при отмене изменений файла")
            }
          }}
        />
      )}

      {/* Модальное окно отката */}
      {showReset && (
        <ResetModal
          repo={repo}
          token={token}
          onClose={() => setShowReset(false)}
          onReset={(commitHash) => {
            setShowReset(false)
            onReset(repo.key, commitHash)
          }}
        />
      )}

      {/* Модальное окно различий с main */}
      {showDiff && (
        <DiffModal
          repo={repo}
          onClose={() => setShowDiff(false)}
        />
      )}

      {/* Модальное окно перезапуска фронтенда */}
      {showFrontendRestart && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl p-6 max-w-md mx-4">
            <h3 className="text-lg font-semibold text-slate-800 mb-4">
              🔄 Перезапустить фронтенд
            </h3>
            <p className="text-slate-600 mb-4">
              Выберите способ перезапуска:
            </p>
            <div className="space-y-2 mb-4">
              <button
                onClick={() => {
                  setShowFrontendRestart(false)
                  onAction("restart-frontend", repo.key)
                }}
                disabled={isLoading}
                className="w-full px-4 py-3 text-left text-sm font-medium bg-blue-50 border border-blue-300 text-blue-700 rounded-lg hover:bg-blue-100 disabled:opacity-50"
              >
                <div className="font-semibold">Обычный перезапуск</div>
                <div className="text-xs text-blue-600 mt-1">Просто перезапустить процесс</div>
              </button>
              <button
                onClick={() => {
                  setShowFrontendRestart(false)
                  onAction("restart-frontend-clean", repo.key)
                }}
                disabled={isLoading}
                className="w-full px-4 py-3 text-left text-sm font-medium bg-blue-100 border border-blue-400 text-blue-800 rounded-lg hover:bg-blue-200 disabled:opacity-50"
              >
                <div className="font-semibold">С очисткой кэша</div>
                <div className="text-xs text-blue-700 mt-1">Удалить .next и перезапустить</div>
              </button>
            </div>
            <div className="flex justify-end">
              <button
                onClick={() => setShowFrontendRestart(false)}
                className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg"
              >
                Отмена
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Модальное окно пересборки фронтенда */}
      {showFrontendRebuild && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl p-6 max-w-md mx-4">
            <h3 className="text-lg font-semibold text-slate-800 mb-4">
              🔨 Пересобрать фронтенд
            </h3>
            <p className="text-slate-600 mb-4">
              Выберите способ пересборки:
            </p>
            <div className="space-y-2 mb-4">
              <button
                onClick={() => {
                  setShowFrontendRebuild(false)
                  onAction("rebuild-frontend", repo.key)
                }}
                disabled={isLoading}
                className="w-full px-4 py-3 text-left text-sm font-medium bg-amber-50 border border-amber-300 text-amber-700 rounded-lg hover:bg-amber-100 disabled:opacity-50"
              >
                <div className="font-semibold">Обычная пересборка</div>
                <div className="text-xs text-amber-600 mt-1">npm run build + перезапуск</div>
              </button>
              <button
                onClick={() => {
                  setShowFrontendRebuild(false)
                  onAction("rebuild-frontend-clean", repo.key)
                }}
                disabled={isLoading}
                className="w-full px-4 py-3 text-left text-sm font-medium bg-amber-100 border border-amber-400 text-amber-800 rounded-lg hover:bg-amber-200 disabled:opacity-50"
              >
                <div className="font-semibold">С очисткой кэша</div>
                <div className="text-xs text-amber-700 mt-1">Удалить .next, собрать и перезапустить</div>
              </button>
            </div>
            <div className="flex justify-end">
              <button
                onClick={() => setShowFrontendRebuild(false)}
                className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg"
              >
                Отмена
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Модальное окно Force Push */}
      {showForcePush && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl p-6 max-w-md mx-4">
            <h3 className="text-lg font-semibold text-red-600 mb-2">
              ⚠️ Force Push
            </h3>
            <p className="text-slate-600 mb-4">
              Вы собираетесь <span className="font-bold text-red-600">перезаписать удалённую ветку</span> локальной версией.
            </p>
            <div className="bg-red-50 border border-red-200 rounded-lg p-3 mb-4 text-sm">
              <div className="font-semibold text-red-800 mb-1">Это действие:</div>
              <ul className="text-red-700 list-disc list-inside space-y-1">
                <li>Удалит коммиты на удалённом репозитории</li>
                <li>Перезапишет историю ветки</li>
                <li>Может повлиять на других разработчиков</li>
              </ul>
            </div>
            <div className="flex justify-end gap-3">
              <button
                onClick={() => setShowForcePush(false)}
                className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg"
              >
                Отмена
              </button>
              <button
                onClick={() => {
                  setShowForcePush(false)
                  onAction("force-push", repo.key)
                }}
                disabled={isLoading}
                className="px-4 py-2 text-sm font-medium bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-50"
              >
                ⚡ Подтвердить Force Push
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function LogsPanel({ logs }: { logs: LogEntry[] }) {
  const formatDate = (dateStr: string) => {
    const date = new Date(dateStr)
    return date.toLocaleString("ru-RU", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    })
  }

  const getActionColor = (action: string) => {
    switch (action) {
      case "login": return "text-slate-500"
      case "pull": return "text-blue-600"
      case "push": return "text-purple-600"
      case "merge": return "text-indigo-600"
      case "merge_to_staging": return "text-cyan-600"
      case "merge_from_staging": return "text-teal-600"
      case "build": return "text-amber-600"
      case "restart": return "text-orange-600"
      case "deploy": return "text-green-600"
      default: return "text-slate-600"
    }
  }

  return (
    <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-100 bg-slate-50">
        <h3 className="font-semibold text-slate-800">📋 Журнал операций</h3>
      </div>
      <div className="max-h-[400px] overflow-y-auto">
        {logs.length === 0 ? (
          <div className="px-4 py-8 text-center text-slate-500 text-sm">
            Операций пока нет
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {logs.map((log) => (
              <div key={log.id} className="px-4 py-2 hover:bg-slate-50">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className={`font-medium text-sm ${getActionColor(log.action)}`}>
                      {ACTION_NAMES[log.action] || log.action}
                    </span>
                    {log.repo && (
                      <span className="text-xs text-slate-500">{log.repo}</span>
                    )}
                    {log.status === "failed" && (
                      <span className="text-xs text-red-500">✗</span>
                    )}
                    {log.status === "success" && (
                      <span className="text-xs text-green-500">✓</span>
                    )}
                  </div>
                  <span className="text-xs text-slate-400">{formatDate(log.created_at)}</span>
                </div>
                <div className="text-xs text-slate-500 mt-0.5">
                  {log.username}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ==================== STANDALONE PROJECT CARD ====================

interface StandaloneProject extends Repo {
  description?: string
  github_url?: string
}

function StandaloneProjectCard({
  project,
  onAction,
  onReset,
  actionLoading,
  token
}: {
  project: StandaloneProject
  onAction: (action: string, repoKey: string, sourceBranch?: string, commitMessage?: string) => void
  onReset: (repoKey: string, commitHash: string) => void
  actionLoading: string | null
  token: string
}) {
  const [showCommit, setShowCommit] = useState(false)
  const [showReset, setShowReset] = useState(false)
  const [showUncommitted, setShowUncommitted] = useState(false)
  const [showFrontendRestart, setShowFrontendRestart] = useState(false)
  const [showPM2Logs, setShowPM2Logs] = useState<{ repo: string; pm2Name: string } | null>(null)
  const [showForcePush, setShowForcePush] = useState(false)
  const [uncommittedLoading, setUncommittedLoading] = useState(false)
  const [uncommittedError, setUncommittedError] = useState<string | null>(null)
  const [uncommittedFiles, setUncommittedFiles] = useState<UncommittedFile[]>([])
  const isLoading = actionLoading === project.key

  const loadUncommitted = useCallback(async () => {
    if (!token) {
      setUncommittedError("Нет токена")
      return
    }
    setUncommittedLoading(true)
    setUncommittedError(null)
    try {
      const res = await fetch(`${API_URL}/api/repos/${project.key}/uncommitted`, {
        headers: { Authorization: `Bearer ${token}` }
      })
      const data = await res.json()
      if (data.success) {
        setUncommittedFiles(data.files || [])
      } else {
        setUncommittedError(data.error || "Не удалось получить изменения")
      }
    } catch {
      setUncommittedError("Ошибка сети")
    } finally {
      setUncommittedLoading(false)
    }
  }, [project.key, token])

  return (
    <div className="bg-gradient-to-r from-sky-50 to-blue-50 rounded-xl border-2 border-sky-200 p-5">
      <div className="flex items-start justify-between mb-4">
        <div>
          <div className="flex items-center gap-3">
            <span className="text-2xl">📊</span>
            <div>
              <h2 className="text-xl font-bold text-sky-800">PLAN — Планирование</h2>
              <p className="text-sm text-sky-600">Планирование производства и прогнозирование</p>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {project.http_status && <StatusBadge status={project.http_status} />}
          {project.pm2.map((p, i) => (
            <div key={i} className="flex items-center gap-1">
              <StatusBadge status={p.status} />
              <button
                onClick={() => setShowPM2Logs({ repo: project.key, pm2Name: p.name })}
                className="text-xs px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded border border-slate-300"
                title={`Просмотр логов ${p.name}`}
              >
                📋
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-4 mb-4">
        <div className="bg-white/60 rounded-lg p-3">
          <div className="text-xs text-slate-500 mb-1">Ветка</div>
          <div className="font-mono text-sm font-medium">{project.branch}</div>
        </div>
        <div className="bg-white/60 rounded-lg p-3">
          <div className="text-xs text-slate-500 mb-1">Коммит</div>
          <div className="font-mono text-sm">{project.commit_hash}</div>
        </div>
        <div className="bg-white/60 rounded-lg p-3">
          <div className="text-xs text-slate-500 mb-1">Статус</div>
          <div className="text-sm">
            {project.synced ? (
              <span className="text-green-600">✓ Синхронизирован</span>
            ) : (
              <div className="flex items-center gap-2">
                <span className="text-orange-600">
                  {project.ahead > 0 && project.behind > 0 ? (
                    `↑${project.ahead} ↓${project.behind}`
                  ) : project.ahead > 0 ? (
                    `↑${project.ahead} впереди`
                  ) : project.behind > 0 ? (
                    `↓${project.behind} отстаёт`
                  ) : (
                    "Есть изменения"
                  )}
                </span>
                {(project.ahead > 0 || project.behind > 0) && (
                  <button
                    onClick={() => setShowForcePush(true)}
                    disabled={isLoading}
                    className="px-1.5 py-0.5 text-xs font-medium bg-red-500 text-white rounded hover:bg-red-600 disabled:opacity-50"
                    title="Force Push — перезаписать удалённую ветку"
                  >
                    ⚡
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 mb-3">
        <div className="text-xs text-slate-500 truncate flex-1" title={project.last_commit}>
          {project.last_commit}
        </div>
        {project.uncommitted > 0 && (
          <button
            onClick={() => {
              setShowUncommitted(true)
              loadUncommitted()
            }}
            className="text-xs text-yellow-600 font-medium underline whitespace-nowrap"
          >
            {project.uncommitted} незакоммичено
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          onClick={() => onAction("pull", project.key)}
          disabled={isLoading}
          className="px-4 py-2 text-sm font-medium bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50"
        >
          Обновить
        </button>
        {project.uncommitted > 0 && (
          <button
            onClick={() => setShowCommit(true)}
            disabled={isLoading}
            className="px-4 py-2 text-sm font-medium bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
          >
            💾 Закоммитить
          </button>
        )}
        <button
          onClick={() => onAction("push", project.key)}
          disabled={isLoading}
          className="px-4 py-2 text-sm font-medium bg-purple-600 text-white rounded-lg hover:bg-purple-700 disabled:opacity-50"
        >
          Отправить
        </button>
        <button
          onClick={() => setShowFrontendRestart(true)}
          disabled={isLoading}
          className="px-4 py-2 text-sm font-medium bg-blue-50 border border-blue-300 text-blue-700 rounded-lg hover:bg-blue-100 disabled:opacity-50"
          title="Перезапустить фронтенд"
        >
          🔄 Фронт
        </button>
        <button
          onClick={() => onAction("restart", project.key)}
          disabled={isLoading}
          className="px-4 py-2 text-sm font-medium bg-orange-500 text-white rounded-lg hover:bg-orange-600 disabled:opacity-50"
        >
          🔄 Перезапуск
        </button>
        <button
          onClick={() => setShowReset(true)}
          disabled={isLoading}
          className="px-4 py-2 text-sm font-medium bg-slate-600 text-white rounded-lg hover:bg-slate-700 disabled:opacity-50"
        >
          ⏪ Откат
        </button>
      </div>

      {isLoading && (
        <div className="mt-3 text-sm text-slate-500 flex items-center gap-2">
          <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
          </svg>
          Выполняется...
        </div>
      )}

      {/* Модальное окно отката */}
      {showReset && (
        <ResetModal
          repo={project}
          token={token}
          onClose={() => setShowReset(false)}
          onReset={(commitHash) => {
            setShowReset(false)
            onReset(project.key, commitHash)
          }}
        />
      )}

      {/* Незакоммиченные изменения */}
      {showUncommitted && (
        <UncommittedModal
          repo={project}
          files={uncommittedFiles}
          loading={uncommittedLoading}
          error={uncommittedError}
          onClose={() => setShowUncommitted(false)}
          onRefresh={loadUncommitted}
          token={token}
          onDiscardAll={async (includeUntracked) => {
            const res = await fetch(`${API_URL}/api/repos/${project.key}/discard-all`, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json"
              },
              body: JSON.stringify({ include_untracked: includeUntracked })
            })
            const data = await res.json()
            if (!data.success) {
              throw new Error(data.error || "Ошибка при отмене изменений")
            }
          }}
          onDiscardFile={async (filePath) => {
            const res = await fetch(`${API_URL}/api/repos/${project.key}/discard-file`, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json"
              },
              body: JSON.stringify({ file_path: filePath })
            })
            const data = await res.json()
            if (!data.success) {
              throw new Error(data.error || "Ошибка при отмене изменений файла")
            }
          }}
        />
      )}

      {/* Модальное окно перезапуска фронтенда */}
      {showFrontendRestart && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl p-6 max-w-md mx-4">
            <h3 className="text-lg font-semibold text-slate-800 mb-4">
              🔄 Перезапустить фронтенд
            </h3>
            <p className="text-slate-600 mb-4">
              Выберите способ перезапуска:
            </p>
            <div className="space-y-2 mb-4">
              <button
                onClick={() => {
                  setShowFrontendRestart(false)
                  onAction("restart-frontend", project.key)
                }}
                disabled={isLoading}
                className="w-full px-4 py-3 text-left text-sm font-medium bg-blue-50 border border-blue-300 text-blue-700 rounded-lg hover:bg-blue-100 disabled:opacity-50"
              >
                <div className="font-semibold">Обычный перезапуск</div>
                <div className="text-xs text-blue-600 mt-1">Просто перезапустить процесс</div>
              </button>
              <button
                onClick={() => {
                  setShowFrontendRestart(false)
                  onAction("restart-frontend-clean", project.key)
                }}
                disabled={isLoading}
                className="w-full px-4 py-3 text-left text-sm font-medium bg-blue-100 border border-blue-400 text-blue-800 rounded-lg hover:bg-blue-200 disabled:opacity-50"
              >
                <div className="font-semibold">С очисткой кэша</div>
                <div className="text-xs text-blue-700 mt-1">Удалить .next и перезапустить</div>
              </button>
            </div>
            <div className="flex justify-end">
              <button
                onClick={() => setShowFrontendRestart(false)}
                className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg"
              >
                Отмена
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Модальное окно Force Push */}
      {showForcePush && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl p-6 max-w-md mx-4">
            <h3 className="text-lg font-semibold text-red-600 mb-2">
              ⚠️ Force Push
            </h3>
            <p className="text-slate-600 mb-4">
              Вы собираетесь <span className="font-bold text-red-600">перезаписать удалённую ветку</span> локальной версией.
            </p>
            <div className="bg-red-50 border border-red-200 rounded-lg p-3 mb-4 text-sm">
              <div className="font-semibold text-red-800 mb-1">Это действие:</div>
              <ul className="text-red-700 list-disc list-inside space-y-1">
                <li>Удалит коммиты на удалённом репозитории</li>
                <li>Перезапишет историю ветки</li>
              </ul>
            </div>
            <div className="flex justify-end gap-3">
              <button
                onClick={() => setShowForcePush(false)}
                className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg"
              >
                Отмена
              </button>
              <button
                onClick={() => {
                  setShowForcePush(false)
                  onAction("force-push", project.key)
                }}
                disabled={isLoading}
                className="px-4 py-2 text-sm font-medium bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-50"
              >
                ⚡ Подтвердить Force Push
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Модальное окно коммита */}
      {showCommit && (
        <CommitModal
          repo={project}
          onClose={() => setShowCommit(false)}
          onCommit={(message) => {
            setShowCommit(false)
            onAction("commit", project.key, undefined, message)
          }}
        />
      )}

      {/* Модальное окно PM2 логов */}
      {showPM2Logs && showPM2Logs.repo === project.key && (
        <PM2LogsModal
          repo={project}
          pm2Name={showPM2Logs.pm2Name}
          token={token}
          onClose={() => setShowPM2Logs(null)}
        />
      )}
    </div>
  )
}

// ==================== ГЛАВНАЯ СТРАНИЦА ====================


export default function Home() {
  const [token, setToken] = useState<string | null>(null)
  const [username, setUsername] = useState<string | null>(null)
  const [repos, setRepos] = useState<Repo[]>([])
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [message, setMessage] = useState<{
    type: "success" | "error";
    text: string;
    details?: {
      error?: string;
      output?: string;
      stdout?: string;
      stderr?: string;
      command?: string;
      cwd?: string;
      returncode?: number;
      errors?: Array<{ process: string; command: string; error: string; output: string }>;
    }
  } | null>(null)
  const [conflictModal, setConflictModal] = useState<{
    repoKey: string
    files: ConflictFile[]
    oursLabel?: string
    theirsLabel?: string
  } | null>(null)
  const [showHelp, setShowHelp] = useState(false)
  const [showPushTest, setShowPushTest] = useState(false)
  const [pushUsers, setPushUsers] = useState<{ id: number, name: string, account: string, platforms: string }[]>([])
  const [pushTestResult, setPushTestResult] = useState<{ success: boolean, success_count?: number, total?: number, results?: { status: string, platform: string, device: string, error_code?: string, error?: string }[], error?: string } | null>(null)
  const [pushTestLoading, setPushTestLoading] = useState(false)
  const [pushTitle, setPushTitle] = useState("Тест от системы")
  const [pushBody, setPushBody] = useState("Тестовое уведомление")

  // Навигация между разделами
  const [activeSection, setActiveSection] = useState<"gitflow" | "plan">("gitflow")
  const [standaloneProjects, setStandaloneProjects] = useState<StandaloneProject[]>([])
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)

  // Загрузка токена из localStorage
  useEffect(() => {
    const savedToken = localStorage.getItem("git_flow_token")
    const savedUsername = localStorage.getItem("git_flow_username")
    if (savedToken) {
      setToken(savedToken)
      setUsername(savedUsername)
    }
    setLoading(false)
  }, [])

  // Загрузка данных
  const fetchData = useCallback(async (showRefreshing = false) => {
    if (!token) return

    if (showRefreshing) {
      setRefreshing(true)
    }

    try {
      const [reposRes, logsRes, standaloneRes] = await Promise.all([
        fetch(`${API_URL}/api/repos`, {
          headers: { Authorization: `Bearer ${token}` }
        }),
        fetch(`${API_URL}/api/logs?limit=30`, {
          headers: { Authorization: `Bearer ${token}` }
        }),
        fetch(`${API_URL}/api/standalone-projects`, {
          headers: { Authorization: `Bearer ${token}` }
        }).catch(() => null)
      ])

      if (reposRes.status === 401 || logsRes.status === 401) {
        handleLogout()
        return
      }

      const reposData = await reposRes.json()
      const logsData = await logsRes.json()
      const standaloneData = standaloneRes ? await standaloneRes.json() : { projects: [] }

      setRepos(reposData.repos || [])
      setLogs(logsData.logs || [])
      setStandaloneProjects(standaloneData.projects || [])

      // Проверяем конфликты для всех репозиториев
      if (reposData.repos) {
        for (const repo of reposData.repos) {
          try {
            const conflictsRes = await fetch(`${API_URL}/api/repos/${repo.key}/conflicts`, {
              headers: { Authorization: `Bearer ${token}` }
            })
            if (conflictsRes.ok) {
              const conflictsData = await conflictsRes.json()
              if (conflictsData.conflict && conflictsData.files && conflictsData.files.length > 0) {
                setConflictModal({
                  repoKey: repo.key,
                  files: conflictsData.files,
                  oursLabel: conflictsData.ours_label,
                  theirsLabel: conflictsData.theirs_label
                })
                break // Показываем только первый найденный конфликт
              }
            }
          } catch (error) {
            // Игнорируем ошибки проверки конфликтов
          }
        }
      }
    } catch (error) {
      console.error("Ошибка загрузки данных:", error)
    } finally {
      if (showRefreshing) {
        setRefreshing(false)
      }
      setLoading(false)
    }
  }, [token])

  useEffect(() => {
    fetchData()
    const interval = setInterval(fetchData, 60000)
    return () => clearInterval(interval)
  }, [fetchData])

  const handleLogin = (newToken: string, newUsername: string) => {
    setToken(newToken)
    setUsername(newUsername)
  }

  const handleLogout = () => {
    localStorage.removeItem("git_flow_token")
    localStorage.removeItem("git_flow_username")
    setToken(null)
    setUsername(null)
  }

  const handleAction = async (action: string, repoKey: string, sourceBranch?: string, commitMessage?: string) => {
    if (!token) return

    setActionLoading(repoKey)
    setMessage(null)

    try {
      let url = `${API_URL}/api/repos/${repoKey}/${action}`
      let body: object | undefined

      if (action === "merge") {
        body = { source_branch: sourceBranch }
      } else if (action === "deploy") {
        body = { source_branch: sourceBranch }
      } else if (action === "commit") {
        body = { message: commitMessage || "" }
      } else if (action === "merge-abort") {
        body = { confirmed: true }
      } else if (action === "merge_to_staging") {
        // Специальный случай: переносим изменения из preview в staging
        url = `${API_URL}/api/repos/${repoKey}/merge_to_staging`
      } else if (action === "merge_from_staging") {
        // Специальный случай: подтягиваем изменения из staging в preview
        url = `${API_URL}/api/repos/${repoKey}/merge_from_staging`
      } else if (action === "restart-frontend") {
        url = `${API_URL}/api/repos/${repoKey}/restart-frontend`
      } else if (action === "restart-frontend-clean") {
        url = `${API_URL}/api/repos/${repoKey}/frontend/restart-clean`
      } else if (action === "rebuild-frontend") {
        url = `${API_URL}/api/repos/${repoKey}/frontend/rebuild?clean_cache=false`
      } else if (action === "rebuild-frontend-clean") {
        url = `${API_URL}/api/repos/${repoKey}/frontend/rebuild?clean_cache=true`
      }

      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json"
        },
        body: body ? JSON.stringify(body) : undefined
      })

      const data = await res.json()

      const actionName = ACTION_NAMES[action] || action
      if (data.conflict && data.files) {
        // При merge_to_staging конфликты происходят в staging, не в исходном репозитории
        // При merge_from_staging конфликты происходят в preview (текущем репозитории)
        const conflictRepoKey = action === "merge_to_staging" ? "staging" : repoKey
        setConflictModal({
          repoKey: conflictRepoKey,
          files: data.files,
          oursLabel: data.ours_label,
          theirsLabel: data.theirs_label
        })
      } else if (data.success) {
        setMessage({ type: "success", text: `${actionName} для ${repoKey} выполнен успешно` })
        fetchData()
      } else {
        // Сохраняем полную информацию об ошибке для детального просмотра
        const errorText = data.error || data.output || data.stderr || "Ошибка выполнения"
        setMessage({
          type: "error",
          text: errorText.length > 100 ? errorText.substring(0, 100) + "..." : errorText,
          details: {
            error: data.error || data.stderr || data.output,
            output: data.output || (data.stdout && data.stderr ? data.stdout + "\n\n--- stderr ---\n" + data.stderr : data.stderr || data.stdout),
            stdout: data.stdout,
            stderr: data.stderr,
            command: data.command,
            cwd: data.cwd,
            returncode: data.returncode,
            errors: data.errors
          }
        })
        fetchData()
      }
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error)
      setMessage({ type: "error", text: `Ошибка сети: ${errMsg}`, details: { error: errMsg } })
    } finally {
      setActionLoading(null)
    }
  }

  const handleRestartApi = async (apiName: "prod" | "staging") => {
    if (!token) return

    setActionLoading(`api-${apiName}`)
    setMessage(null)

    try {
      const res = await fetch(`${API_URL}/api/restart-api/${apiName}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json"
        }
      })

      const data = await res.json()

      if (data.success) {
        setMessage({ type: "success", text: `API ${apiName.toUpperCase()} перезапущен успешно` })
      } else {
        setMessage({
          type: "error",
          text: data.error || data.output || "Ошибка перезапуска API",
          details: {
            error: data.error,
            output: data.output,
            command: data.command,
            cwd: data.cwd,
            returncode: data.returncode
          }
        })
      }

      fetchData()
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error)
      setMessage({ type: "error", text: `Ошибка сети: ${errMsg}`, details: { error: errMsg } })
    } finally {
      setActionLoading(null)
    }
  }

  const handleReset = async (repoKey: string, commitHash: string) => {
    if (!token) return

    setActionLoading(repoKey)
    setMessage(null)

    try {
      const res = await fetch(`${API_URL}/api/repos/${repoKey}/reset`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ commit_hash: commitHash })
      })

      const data = await res.json()

      if (data.success) {
        setMessage({ type: "success", text: `Откат ${repoKey} к ${commitHash} выполнен успешно` })
      } else {
        setMessage({
          type: "error",
          text: data.error || data.output || "Ошибка отката",
          details: {
            error: data.error,
            output: data.output,
            command: data.command,
            cwd: data.cwd,
            returncode: data.returncode
          }
        })
      }

      fetchData()
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error)
      setMessage({ type: "error", text: `Ошибка сети: ${errMsg}`, details: { error: errMsg } })
    } finally {
      setActionLoading(null)
    }
  }

  const handleResolveConflicts = async (repoKey: string, choices: Array<{ file: string; side: "ours" | "theirs" }>) => {
    if (!token) return
    setMessage(null)
    setActionLoading(repoKey)
    try {
      const res = await fetch(`${API_URL}/api/repos/${repoKey}/resolve-conflicts`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ files: choices })
      })
      const data = await res.json()

      if (data.conflict && data.files) {
        // Остались нерешенные конфликты, обновляем список
        setConflictModal({
          repoKey,
          files: data.files,
          oursLabel: data.ours_label,
          theirsLabel: data.theirs_label
        })
        setMessage({ type: "error", text: data.message || "Остались нерешенные конфликты" })
      } else if (data.success) {
        setConflictModal(null)
        setMessage({ type: "success", text: data.message || "Конфликты решены" })
        fetchData()
      } else {
        setMessage({ type: "error", text: data.error || data.output || "Ошибка применения решений" })
      }
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error)
      setMessage({ type: "error", text: `Ошибка сети: ${errMsg}`, details: { error: errMsg } })
    } finally {
      setActionLoading(null)
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-100">
        <div className="animate-spin h-8 w-8 border-4 border-blue-600 border-t-transparent rounded-full" />
      </div>
    )
  }

  if (!token) {
    return <LoginForm onLogin={handleLogin} />
  }

  // Разделяем репозитории
  const prodRepo = repos.find(r => r.key === "prod")
  const stagingRepo = repos.find(r => r.key === "staging")
  const previewRepos = repos.filter(r => !["prod", "staging"].includes(r.key))
  const planProject = standaloneProjects.find(p => p.key === "plan")

  return (
    <div className="min-h-screen bg-slate-100 flex">
      {/* Sidebar */}
      <aside className={`${sidebarCollapsed ? 'w-14' : 'w-52'} bg-slate-900 text-white flex flex-col flex-shrink-0 sticky top-0 h-screen transition-all duration-200 z-20`}>
        {/* Logo */}
        <div className={`px-3 py-4 border-b border-slate-700 flex items-center ${sidebarCollapsed ? 'justify-center' : 'justify-between'}`}>
          {!sidebarCollapsed && <span className="text-sm font-bold tracking-wide">Git Flow Panel</span>}
          <button
            onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
            className="p-1 rounded hover:bg-slate-700 text-slate-400 hover:text-white"
            title={sidebarCollapsed ? "Развернуть" : "Свернуть"}
          >
            <svg className={`w-4 h-4 transition-transform ${sidebarCollapsed ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 19l-7-7 7-7m8 14l-7-7 7-7" />
            </svg>
          </button>
        </div>

        {/* Nav items */}
        <nav className="flex-1 py-3 space-y-1 px-2">
          {/* Git Flow */}
          <button
            onClick={() => setActiveSection("gitflow")}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
              activeSection === "gitflow"
                ? "bg-blue-600 text-white"
                : "text-slate-300 hover:bg-slate-800 hover:text-white"
            }`}
            title="Git Flow"
          >
            <svg className="w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
            {!sidebarCollapsed && <span>Git Flow</span>}
          </button>

          {/* Plan */}
          <button
            onClick={() => setActiveSection("plan")}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
              activeSection === "plan"
                ? "bg-sky-600 text-white"
                : "text-slate-300 hover:bg-slate-800 hover:text-white"
            }`}
            title="Plan"
          >
            <svg className="w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
            </svg>
            {!sidebarCollapsed && <span>Plan</span>}
            {!sidebarCollapsed && planProject && (
              <span className={`ml-auto w-2 h-2 rounded-full flex-shrink-0 ${planProject.http_status === "online" ? "bg-green-400" : "bg-red-400"}`} />
            )}
          </button>
        </nav>

        {/* User */}
        <div className={`border-t border-slate-700 px-3 py-3 ${sidebarCollapsed ? 'text-center' : ''}`}>
          {!sidebarCollapsed ? (
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-400 truncate">{username}</span>
              <button
                onClick={handleLogout}
                className="text-xs text-slate-400 hover:text-white"
                title="Выход"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
                </svg>
              </button>
            </div>
          ) : (
            <button
              onClick={handleLogout}
              className="text-slate-400 hover:text-white"
              title="Выход"
            >
              <svg className="w-4 h-4 mx-auto" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
              </svg>
            </button>
          )}
        </div>
      </aside>

      {/* Main content area */}
      <div className="flex-1 min-w-0">
        {/* Header */}
        <header className="bg-white border-b border-slate-200 sticky top-0 z-10">
          <div className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between">
            <div>
              <h1 className="text-xl font-bold text-slate-800">
                {activeSection === "gitflow" ? "Git Flow" : "Plan"}
              </h1>
            </div>
            <div className="flex items-center gap-3">
              <button
                onClick={() => setShowHelp(true)}
                className="p-2 text-slate-500 hover:bg-slate-100 rounded-lg"
                title="Инструкция"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093m0 3h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              </button>
              <button
                onClick={() => fetchData(true)}
                disabled={refreshing}
                className="p-2 text-slate-500 hover:bg-slate-100 rounded-lg disabled:opacity-50"
                title="Обновить"
              >
                <svg className={`w-5 h-5 ${refreshing ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
              </button>
              <span className="text-sm text-slate-600 bg-slate-100 px-3 py-1 rounded-lg">{username}</span>
              <button
                onClick={handleLogout}
                className="px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 rounded-lg border border-slate-200"
              >
                Выход
              </button>
            </div>
          </div>
        </header>

        {/* Сообщение */}
        {message && (
          <ErrorMessage
            message={message}
            onClose={() => setMessage(null)}
          />
        )}

        {/* Конфликты при merge */}
        {conflictModal && (
          <ConflictModal
            repo={repos.find(r => r.key === conflictModal.repoKey) || standaloneProjects.find(r => r.key === conflictModal.repoKey) || { key: conflictModal.repoKey, name: conflictModal.repoKey } as Repo}
            files={conflictModal.files}
            oursLabel={conflictModal.oursLabel || "ours"}
            theirsLabel={conflictModal.theirsLabel || "theirs"}
            onClose={() => setConflictModal(null)}
            onResolve={(choices) => handleResolveConflicts(conflictModal.repoKey, choices)}
            onAbort={async () => {
              await handleAction("merge-abort" as any, conflictModal.repoKey)
              setConflictModal(null)
              fetchData()
            }}
          />
        )}

        {/* ========== GIT FLOW SECTION ========== */}
        {activeSection === "gitflow" && (
          <main className="max-w-7xl mx-auto px-4 py-6">
            <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
              {/* Левая колонка: репозитории */}
              <div className="lg:col-span-3 space-y-4">
                {/* PROD */}
                {prodRepo && token && (
                  <ProdCard
                    repo={prodRepo}
                    onAction={handleAction}
                    onRestartApi={handleRestartApi}
                    onReset={handleReset}
                    actionLoading={actionLoading}
                    token={token}
                  />
                )}

                {/* Стрелка */}
                <div className="flex justify-center text-slate-400">
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 10l7-7m0 0l7 7m-7-7v18" />
                  </svg>
                </div>

                {/* STAGING */}
                {stagingRepo && token && (
                  <StagingCard
                    repo={stagingRepo}
                    onAction={handleAction}
                    onRestartApi={handleRestartApi}
                    onReset={handleReset}
                    actionLoading={actionLoading}
                    token={token}
                  />
                )}

                {/* Стрелка */}
                <div className="flex justify-center text-slate-400">
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 10l7-7m0 0l7 7m-7-7v18" />
                  </svg>
                </div>

                {/* Preview */}
                <div>
                  <h3 className="text-sm font-medium text-slate-500 mb-3">Рабочие копии разработчиков</h3>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {previewRepos.map((repo) => (
                      <PreviewCard
                        key={repo.key}
                        repo={repo}
                        onAction={handleAction}
                        onReset={handleReset}
                        actionLoading={actionLoading}
                        token={token || ""}
                      />
                    ))}
                  </div>
                </div>
              </div>

              {/* Правая колонка: логи */}
              <div className="lg:col-span-1">
                <LogsPanel logs={logs} />
              </div>
            </div>
          </main>
        )}

        {/* ========== PLAN SECTION ========== */}
        {activeSection === "plan" && (
          <main className="max-w-7xl mx-auto px-4 py-6">
            <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
              <div className="lg:col-span-3">
                {planProject && token ? (
                  <StandaloneProjectCard
                    project={planProject}
                    onAction={handleAction}
                    onReset={handleReset}
                    actionLoading={actionLoading}
                    token={token}
                  />
                ) : (
                  <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-slate-500">
                    <svg className="w-12 h-12 mx-auto mb-3 text-slate-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                    </svg>
                    <p>Загрузка проекта Plan...</p>
                  </div>
                )}
              </div>
              <div className="lg:col-span-1">
                <LogsPanel logs={logs.filter(l => l.repo === "plan")} />
              </div>
            </div>
          </main>
        )}
      </div>

      {/* Модальное окно с инструкцией */}
      {showHelp && <HelpModal onClose={() => setShowHelp(false)} />}

      {/* Кнопка Push Test */}
      <button
        onClick={async () => {
          setShowPushTest(true)
          setPushTestResult(null)
          try {
            const res = await fetch(`${API_URL}/api/push/users`, {
              headers: { Authorization: `Bearer ${token}` }
            })
            const data = await res.json()
            if (data.success) setPushUsers(data.users)
          } catch (e) {
            console.error('Failed to load push users:', e)
          }
        }}
        className="fixed bottom-4 right-4 bg-purple-600 hover:bg-purple-700 text-white px-4 py-2 rounded-lg shadow-lg flex items-center gap-2 z-50"
      >
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
        </svg>
        Push Test
      </button>

      {/* Модальное окно Push Test */}
      {showPushTest && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-2xl w-full max-h-[80vh] overflow-hidden">
            <div className="bg-purple-600 text-white px-6 py-4 flex justify-between items-center">
              <h2 className="text-lg font-semibold">🔔 Тестирование Push-уведомлений</h2>
              <button onClick={() => setShowPushTest(false)} className="text-white/80 hover:text-white">
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div className="p-6 overflow-y-auto max-h-[60vh]">
              {/* Поля для ввода сообщения */}
              <div className="mb-4 space-y-3 bg-slate-50 rounded-lg p-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Заголовок</label>
                  <input
                    type="text"
                    value={pushTitle}
                    onChange={(e) => setPushTitle(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-purple-500"
                    placeholder="Заголовок уведомления"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Текст сообщения</label>
                  <textarea
                    value={pushBody}
                    onChange={(e) => setPushBody(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-purple-500"
                    placeholder="Текст уведомления"
                    rows={2}
                  />
                </div>
              </div>

              <div className="flex justify-between items-center mb-4">
                <p className="text-sm text-slate-600">
                  Выберите пользователя или отправьте всем.
                </p>
                {pushUsers.length > 0 && (
                  <button
                    onClick={async () => {
                      setPushTestLoading(true)
                      setPushTestResult(null)
                      const allResults: { status: string, platform: string, device: string, error_code?: string, error?: string, user?: string }[] = []
                      let totalSuccess = 0
                      let totalCount = 0
                      for (const user of pushUsers) {
                        try {
                          const res = await fetch(`${API_URL}/api/push/test`, {
                            method: 'POST',
                            headers: {
                              'Content-Type': 'application/json',
                              Authorization: `Bearer ${token}`
                            },
                            body: JSON.stringify({
                              user_id: user.id,
                              title: pushTitle || 'Тест от системы',
                              body: pushBody || `Сообщение для ${user.name}`
                            })
                          })
                          const data = await res.json()
                          if (data.results) {
                            data.results.forEach((r: { status: string, platform: string, device: string, error_code?: string, error?: string }) => {
                              allResults.push({ ...r, user: user.name })
                            })
                            totalSuccess += data.success_count || 0
                            totalCount += data.total || 0
                          }
                        } catch (e) {
                          allResults.push({ status: 'failed', platform: 'N/A', device: 'N/A', error: String(e), user: user.name })
                          totalCount++
                        }
                      }
                      setPushTestResult({
                        success: totalSuccess > 0,
                        success_count: totalSuccess,
                        total: totalCount,
                        results: allResults
                      })
                      setPushTestLoading(false)
                    }}
                    disabled={pushTestLoading}
                    className="bg-green-600 hover:bg-green-700 disabled:bg-green-300 text-white px-4 py-2 rounded font-medium"
                  >
                    {pushTestLoading ? 'Отправка...' : '📢 Отправить всем'}
                  </button>
                )}
              </div>

              {pushUsers.length === 0 ? (
                <p className="text-center text-slate-500 py-4">Загрузка пользователей...</p>
              ) : (
                <div className="space-y-2">
                  {pushUsers.map(user => (
                    <div key={user.id} className="flex items-center justify-between bg-slate-50 rounded-lg p-3">
                      <div>
                        <span className="font-medium">{user.name}</span>
                        <span className="text-slate-500 text-sm ml-2">@{user.account}</span>
                        <span className="text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded ml-2">{user.platforms}</span>
                      </div>
                      <button
                        onClick={async () => {
                          setPushTestLoading(true)
                          setPushTestResult(null)
                          try {
                            const res = await fetch(`${API_URL}/api/push/test`, {
                              method: 'POST',
                              headers: {
                                'Content-Type': 'application/json',
                                Authorization: `Bearer ${token}`
                              },
                              body: JSON.stringify({
                                user_id: user.id,
                                title: pushTitle || 'Тест от системы',
                                body: pushBody || `Тестовое уведомление для ${user.name}`
                              })
                            })
                            const data = await res.json()
                            setPushTestResult(data)
                          } catch (e) {
                            setPushTestResult({ success: false, error: String(e) })
                          }
                          setPushTestLoading(false)
                        }}
                        disabled={pushTestLoading}
                        className="bg-purple-600 hover:bg-purple-700 disabled:bg-purple-300 text-white px-3 py-1.5 rounded text-sm"
                      >
                        {pushTestLoading ? '...' : 'Отправить'}
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {pushTestResult && (
                <div className={`mt-4 p-4 rounded-lg ${pushTestResult.success ? 'bg-green-50 border border-green-200' : 'bg-red-50 border border-red-200'}`}>
                  <h3 className={`font-semibold ${pushTestResult.success ? 'text-green-700' : 'text-red-700'}`}>
                    {pushTestResult.success ? `✅ Отправлено: ${pushTestResult.success_count}/${pushTestResult.total}` : '❌ Ошибка'}
                  </h3>
                  {pushTestResult.results && (
                    <div className="mt-2 space-y-1 text-sm">
                      {pushTestResult.results.map((r, i) => (
                        <div key={i} className={r.status === 'success' ? 'text-green-600' : 'text-red-600'}>
                          {r.status === 'success' ? '✓' : '✗'} {r.platform} ({r.device})
                          {r.error && <span className="text-xs"> - {r.error_code}</span>}
                        </div>
                      ))}
                    </div>
                  )}
                  {pushTestResult.error && <p className="text-red-600 text-sm mt-1">{pushTestResult.error}</p>}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
