module.exports = {
  apps: [
    {
      name: 'git-flow-panel-api',
      cwd: '/home/adminvm/git-flow-panel/api',
      script: '/home/adminvm/git-flow-panel/venv/bin/python',
      args: '-m uvicorn app:app --host 0.0.0.0 --port 9001',
      env: {
        PYTHONUNBUFFERED: '1'
      }
    },
    {
      name: 'git-flow-panel-frontend',
      cwd: '/home/adminvm/git-flow-panel/frontend',
      script: 'npm',
      args: 'start -- -p 9000 -H 0.0.0.0',
      env: {
        PORT: '9000',
        HOSTNAME: '0.0.0.0'
      }
    }
  ]
};

