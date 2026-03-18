"""Работа с базой данных PostgreSQL"""

import time
import psycopg2
from psycopg2.extras import RealDictCursor
from contextlib import contextmanager
from config import DB_CONFIG

_MAX_RETRIES = 3
_RETRY_DELAY = 0.3

@contextmanager
def get_db():
    """Контекстный менеджер для подключения к БД с retry при подключении"""
    last_err = None
    conn = None
    for attempt in range(_MAX_RETRIES):
        try:
            conn = psycopg2.connect(
                host=DB_CONFIG["host"],
                port=DB_CONFIG["port"],
                database=DB_CONFIG["database"],
                user=DB_CONFIG["user"],
                password=DB_CONFIG["password"],
                connect_timeout=5,
            )
            break
        except psycopg2.OperationalError as e:
            last_err = e
            if attempt < _MAX_RETRIES - 1:
                time.sleep(_RETRY_DELAY * (attempt + 1))

    if conn is None:
        raise last_err

    try:
        yield conn
    finally:
        conn.close()

def init_tables():
    """Создание таблиц для Git Flow Panel"""
    with get_db() as conn:
        with conn.cursor() as cur:
            # Таблица пользователей панели
            cur.execute("""
                CREATE TABLE IF NOT EXISTS git_flow_users (
                    id SERIAL PRIMARY KEY,
                    username VARCHAR(100) UNIQUE NOT NULL,
                    password_hash VARCHAR(255) NOT NULL,
                    created_at TIMESTAMP DEFAULT NOW(),
                    last_login TIMESTAMP
                )
            """)
            
            # Таблица логов операций
            cur.execute("""
                CREATE TABLE IF NOT EXISTS git_flow_logs (
                    id SERIAL PRIMARY KEY,
                    user_id INTEGER REFERENCES git_flow_users(id),
                    username VARCHAR(100),
                    action VARCHAR(100) NOT NULL,
                    repo VARCHAR(50),
                    details TEXT,
                    status VARCHAR(20) DEFAULT 'success',
                    created_at TIMESTAMP DEFAULT NOW()
                )
            """)
            
            # Индекс для быстрого поиска логов
            cur.execute("""
                CREATE INDEX IF NOT EXISTS idx_git_flow_logs_created_at 
                ON git_flow_logs(created_at DESC)
            """)
            
            conn.commit()

def get_user_by_username(username: str):
    """Получить пользователя по логину"""
    with get_db() as conn:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                "SELECT * FROM git_flow_users WHERE username = %s",
                (username,)
            )
            return cur.fetchone()

def create_user(username: str, password_hash: str):
    """Создать пользователя"""
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO git_flow_users (username, password_hash) VALUES (%s, %s) RETURNING id",
                (username, password_hash)
            )
            conn.commit()
            return cur.fetchone()[0]

def update_last_login(user_id: int):
    """Обновить время последнего входа"""
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE git_flow_users SET last_login = NOW() WHERE id = %s",
                (user_id,)
            )
            conn.commit()

def log_action(user_id: int, username: str, action: str, repo: str = None, details: str = None, status: str = "success"):
    """Записать действие в лог"""
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """INSERT INTO git_flow_logs (user_id, username, action, repo, details, status)
                   VALUES (%s, %s, %s, %s, %s, %s)""",
                (user_id, username, action, repo, details, status)
            )
            conn.commit()

def get_logs(limit: int = 50):
    """Получить последние логи"""
    with get_db() as conn:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """SELECT id, username, action, repo, details, status, created_at
                   FROM git_flow_logs 
                   ORDER BY created_at DESC 
                   LIMIT %s""",
                (limit,)
            )
            return cur.fetchall()

