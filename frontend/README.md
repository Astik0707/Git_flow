# Git Flow Panel — Frontend

Next.js 14 приложение для веб-интерфейса Git Flow Panel.

## Стек

- Next.js 14 (App Router)
- TypeScript
- Tailwind CSS

## Скрипты

```bash
npm run dev    # Режим разработки (localhost:3000)
npm run build  # Сборка
npm run start  # Запуск продакшен-сборки
npm run lint   # ESLint
```

## API

Запросы к `/api/*` проксируются на бэкенд (127.0.0.1:9001). Настройка в `next.config.mjs`:

```js
async rewrites() {
  return [{ source: '/api/:path*', destination: 'http://127.0.0.1:9001/api/:path*' }];
}
```

При `npm run dev` и `npm run start` убедитесь, что API запущен на порту 9001.
