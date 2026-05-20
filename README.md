# Git Flow Panel

Веб-панель для управления Git Flow: pull, push, merge, deploy, сборка и перезапуск PM2 — без терминала.

## Возможности

### Git операции
- **Pull** — обновление из удалённого репозитория
- **Push** / **Force Push** — отправка коммитов
- **Merge** — слияние веток (main → staging, main → preview)
- **Merge to staging** — перенос из preview в staging
- **Merge from staging** — синхронизация preview со staging
- **Commit** — коммит с выбором файлов
- **Reset** — откат к указанному коммиту
- **Discard** — отмена незакоммиченных изменений (всех или по файлу)
- **Merge abort** — отмена незавершённого merge

### Просмотр
- Статус репозитория — ветка, коммит, ahead/behind
- Незакоммиченные изменения (git status) + diff по файлам
- История коммитов
- Diff перед merge/deploy
- Разрешение конфликтов (ours/theirs)
- Логи PM2

### Деплой
- **Build** / **Build clean** — сборка frontend (npm run build)
- **Restart** — перезапуск PM2 процессов
- **Deploy** — полный цикл: merge + build + restart

### Прочее
- Авторизация (JWT)
- Журнал операций
- Standalone-проекты (отдельные репозитории вне основного flow)

## Структура проекта

```
git-flow-panel/
├── api/                    # FastAPI бэкенд
│   ├── app.py             # Эндпоинты
│   ├── auth_service.py    # JWT, пользователи
│   ├── config.py.example # Шаблон конфигурации
│   ├── database.py       # PostgreSQL
│   ├── git_service.py    # Git + PM2
│   └── requirements.txt
├── frontend/              # Next.js 14 + TypeScript + Tailwind
│   ├── app/
│   │   ├── page.tsx      # Основной UI
│   │   ├── layout.tsx
│   │   └── globals.css
│   └── ...
├── ecosystem.config.js.example  # Шаблон PM2
└── config.py             # Не в git! Создаётся из config.py.example
```

## Установка

### 1. Клонирование

```bash
git clone git@github.com:Astik0707/Git_flow.git
cd Git_flow
```

### 2. Конфигурация

```bash
cp api/config.py.example api/config.py
nano api/config.py  # Заполните пути, БД, SECRET_KEY
```

Параметры в `config.py`:
- **DB_CONFIG** — PostgreSQL (хост, порт, база, пользователь, пароль)
- **SECRET_KEY** — JWT (минимум 32 символа)
- **REPOS** — репозитории: `name`, `path`, `branch`, `pm2_names`, `port`, `color`
- **REPO_ORDER** — порядок отображения
- **STANDALONE_PROJECTS** (опционально) — отдельные проекты

### 3. API (Python)

```bash
cd api
python -m venv venv
source venv/bin/activate   # Linux/Mac
# или venv\Scripts\activate  # Windows
pip install -r requirements.txt
```

### 4. Frontend

```bash
cd frontend
npm install
npm run build
```

### 5. PM2 (продакшен)

```bash
cp ecosystem.config.js.example ecosystem.config.js
# Отредактируйте пути в ecosystem.config.js
pm2 start ecosystem.config.js
```

По умолчанию:
- API: порт **9001**
- Frontend: порт **9000**

Next.js проксирует `/api/*` на `127.0.0.1:9001`.

### 6. Первый пользователь

Создание пользователя через API (требуется admin_key из кода):

```bash
curl -X POST http://localhost:9001/api/auth/create-user \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"your_password","admin_key":"CHANGE-THIS-ADMIN-SETUP-KEY"}'
```

## Разработка

```bash
# Терминал 1 — API
cd api && source venv/bin/activate && uvicorn app:app --reload --port 9001

# Терминал 2 — Frontend
cd frontend && npm run dev
```

Frontend dev-сервер по умолчанию на 3000; при необходимости настройте `rewrites` в `next.config.mjs` для проксирования API.

## Требования

- Python 3.10+
- Node.js 18+
- PostgreSQL
- PM2 (опционально, для перезапуска процессов)
- Git

## Лицензия

MIT


## Security Notes

Git Flow Panel is designed as an internal DevOps tool and should not be exposed directly to the public internet.

Recommended deployment:
- run behind VPN, SSH tunnel, or trusted reverse proxy;
- use strong `SECRET_KEY` and `ADMIN_SETUP_KEY` from environment variables;
- restrict CORS origins to trusted frontend domains;
- grant access only to trusted operators;
- avoid storing production secrets in the repository.

Dangerous operations such as force-push, reset, discard and deploy should be used only in trusted internal environments.
