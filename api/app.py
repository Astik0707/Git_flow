"""Git Flow Panel API"""

from fastapi import FastAPI, Depends, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from typing import Optional, List
from datetime import timedelta

import database
import git_service
import auth_service
from config import REPOS, REPO_ORDER, ACCESS_TOKEN_EXPIRE_HOURS, STANDALONE_PROJECTS

app = FastAPI(
    title="Git Flow Panel API",
    description="API для управления Git Flow",
    version="1.0.0"
)

# CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Pydantic модели
class LoginRequest(BaseModel):
    username: str
    password: str

class CreateUserRequest(BaseModel):
    username: str
    password: str
    admin_key: str  # Секретный ключ для создания пользователя

class MergeRequest(BaseModel):
    source_branch: str

class DeployRequest(BaseModel):
    source_branch: Optional[str] = None

class CommitRequest(BaseModel):
    message: str
    files: Optional[List[str]] = None  # Если None - коммитить все изменения

class ResolveConflictsRequest(BaseModel):
    files: List[dict]

class ActionConfirm(BaseModel):
    confirmed: bool = True
class MergeAbortRequest(BaseModel):
    confirmed: bool = True

# ==================== AUTH ====================

@app.post("/api/auth/login")
def login(request: LoginRequest):
    """Авторизация"""
    user = auth_service.authenticate_user(request.username, request.password)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Неверный логин или пароль"
        )
    
    database.update_last_login(user["id"])
    database.log_action(user["id"], user["username"], "login", details="Вход в систему")
    
    access_token = auth_service.create_access_token(
        data={"sub": user["username"], "user_id": user["id"]},
        expires_delta=timedelta(hours=ACCESS_TOKEN_EXPIRE_HOURS)
    )
    
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "username": user["username"],
        "expires_in": ACCESS_TOKEN_EXPIRE_HOURS * 3600
    }

@app.post("/api/auth/create-user")
def create_user(request: CreateUserRequest):
    """Создание пользователя (требует admin_key)"""
    # Простая защита — секретный ключ для создания первого пользователя
    if request.admin_key != "gitflow-admin-setup-2024":
        raise HTTPException(status_code=403, detail="Неверный ключ администратора")
    
    result = auth_service.create_admin_user(request.username, request.password)
    if "error" in result:
        raise HTTPException(status_code=400, detail=result["error"])
    
    return result

@app.get("/api/auth/me")
def get_me(current_user: dict = Depends(auth_service.get_current_user)):
    """Получить текущего пользователя"""
    return current_user

# ==================== REPOS ====================

@app.get("/api/repos")
def get_repos(current_user: dict = Depends(auth_service.get_current_user)):
    """Получить список всех репозиториев и их статус"""
    import concurrent.futures
    
    # Выполняем проверки параллельно для ускорения
    repos = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as executor:
        futures = {executor.submit(git_service.get_repo_status, key): key for key in REPO_ORDER}
        for future in concurrent.futures.as_completed(futures):
            status = future.result()
            repos.append(status)
    
    # Сортируем по порядку REPO_ORDER
    repos.sort(key=lambda x: REPO_ORDER.index(x["key"]) if x["key"] in REPO_ORDER else 999)
    
    return {"repos": repos}

@app.get("/api/repos/{repo_key}")
def get_repo(repo_key: str, current_user: dict = Depends(auth_service.get_current_user)):
    """Получить статус конкретного репозитория"""
    if repo_key not in REPOS and repo_key not in STANDALONE_PROJECTS:
        raise HTTPException(status_code=404, detail=f"Репозиторий {repo_key} не найден")
    return git_service.get_repo_status(repo_key)


@app.get("/api/repos/{repo_key}/uncommitted")
def get_uncommitted(repo_key: str, current_user: dict = Depends(auth_service.get_current_user)):
    """Получить незакоммиченные изменения (список файлов + diff)"""
    result = git_service.get_uncommitted_details(repo_key)
    if not result.get("success"):
        raise HTTPException(status_code=400, detail=result.get("error", "Не удалось получить изменения"))
    return result

@app.get("/api/repos/{repo_key}/conflicts")
def get_conflicts(repo_key: str, current_user: dict = Depends(auth_service.get_current_user)):
    """Получить текущие конфликты merge (если есть незавершенный merge)"""
    from config import REPOS, STANDALONE_PROJECTS
    if repo_key not in REPOS and repo_key not in STANDALONE_PROJECTS:
        raise HTTPException(status_code=404, detail=f"Репозиторий {repo_key} не найден")
    
    repo = REPOS.get(repo_key) or STANDALONE_PROJECTS.get(repo_key)
    path = repo["path"]
    conflicts, ours_label, theirs_label = git_service._get_conflicts(path)
    
    if conflicts:
        return {
            "conflict": True,
            "files": conflicts,
            "ours_label": ours_label,
            "theirs_label": theirs_label
        }
    else:
        return {
            "conflict": False,
            "files": []
        }

# ==================== GIT OPERATIONS ====================

@app.post("/api/repos/{repo_key}/pull")
def pull_repo(repo_key: str, current_user: dict = Depends(auth_service.get_current_user)):
    """Git pull для репозитория"""
    result = git_service.git_pull(repo_key)
    
    database.log_action(
        current_user["user_id"],
        current_user["username"],
        "pull",
        repo_key,
        result.get("output", "")[:500],
        "success" if result["success"] else "failed"
    )
    
    return result

@app.post("/api/repos/{repo_key}/push")
def push_repo(repo_key: str, current_user: dict = Depends(auth_service.get_current_user)):
    """Git push для репозитория"""
    result = git_service.git_push(repo_key)
    
    database.log_action(
        current_user["user_id"],
        current_user["username"],
        "push",
        repo_key,
        result.get("output", "")[:500],
        "success" if result["success"] else "failed"
    )
    
    return result

@app.post("/api/repos/{repo_key}/force-push")
def force_push_repo(repo_key: str, current_user: dict = Depends(auth_service.get_current_user)):
    """Git force push для репозитория - перезаписывает удаленную ветку локальной версией"""
    result = git_service.git_force_push(repo_key)
    
    database.log_action(
        current_user["user_id"],
        current_user["username"],
        "force-push",
        repo_key,
        result.get("output", "")[:500],
        "success" if result["success"] else "failed"
    )
    
    return result

@app.post("/api/repos/{repo_key}/commit")
def commit_repo(repo_key: str, request: CommitRequest, current_user: dict = Depends(auth_service.get_current_user)):
    """Git commit для репозитория"""
    result = git_service.git_commit(repo_key, request.message, request.files)
    
    database.log_action(
        current_user["user_id"],
        current_user["username"],
        "commit",
        repo_key,
        f"message: {request.message[:100]}",
        "success" if result["success"] else "failed"
    )
    
    return result

@app.post("/api/repos/{repo_key}/merge")
def merge_repo(repo_key: str, request: MergeRequest, current_user: dict = Depends(auth_service.get_current_user)):
    """Merge ветки в репозиторий"""
    result = git_service.git_merge(repo_key, request.source_branch)
    
    database.log_action(
        current_user["user_id"],
        current_user["username"],
        "merge",
        repo_key,
        f"origin/{request.source_branch} → {repo_key}: {result.get('output', '')[:300]}",
        "success" if result["success"] else "failed"
    )
    
    return result

@app.post("/api/repos/{repo_key}/merge_to_staging")
def merge_to_staging(repo_key: str, current_user: dict = Depends(auth_service.get_current_user)):
    """Перенос изменений из preview ветки в staging"""
    result = git_service.merge_preview_to_staging(repo_key)
    
    database.log_action(
        current_user["user_id"],
        current_user["username"],
        "merge_to_staging",
        repo_key,
        result.get("output", "")[:500],
        "success" if result["success"] else "failed"
    )
    
    return result

@app.post("/api/repos/{repo_key}/merge_from_staging")
def merge_from_staging(repo_key: str, current_user: dict = Depends(auth_service.get_current_user)):
    """Синхронизация preview со staging - подтянуть изменения из staging"""
    result = git_service.merge_staging_to_preview(repo_key)
    
    database.log_action(
        current_user["user_id"],
        current_user["username"],
        "merge_from_staging",
        repo_key,
        result.get("output", "")[:500],
        "success" if result["success"] else "failed"
    )
    
    return result

@app.post("/api/repos/{repo_key}/build")
def build_repo(repo_key: str, current_user: dict = Depends(auth_service.get_current_user)):
    """npm run build для репозитория"""
    result = git_service.npm_build(repo_key)
    
    database.log_action(
        current_user["user_id"],
        current_user["username"],
        "build",
        repo_key,
        result.get("output", "")[:500],
        "success" if result["success"] else "failed"
    )
    
    return result

@app.post("/api/repos/{repo_key}/build-clean")
def build_clean_repo(repo_key: str, current_user: dict = Depends(auth_service.get_current_user)):
    """npm run build с очисткой кэша (.next) для репозитория"""
    result = git_service.npm_build(repo_key, clean_cache=True)
    
    database.log_action(
        current_user["user_id"],
        current_user["username"],
        "build-clean",
        repo_key,
        result.get("output", "")[:500],
        "success" if result["success"] else "failed"
    )
    
    return result

@app.post("/api/repos/{repo_key}/restart")
def restart_repo(repo_key: str, current_user: dict = Depends(auth_service.get_current_user)):
    """Перезапуск PM2 для репозитория"""
    result = git_service.pm2_restart(repo_key)
    
    database.log_action(
        current_user["user_id"],
        current_user["username"],
        "restart",
        repo_key,
        result.get("output", "")[:300],
        "success" if result["success"] else "failed"
    )
    
    return result

@app.post("/api/repos/{repo_key}/restart-frontend")
def restart_frontend_repo(repo_key: str, current_user: dict = Depends(auth_service.get_current_user)):
    """Перезапуск только фронтенд процессов PM2 для репозитория"""
    result = git_service.pm2_restart_frontend(repo_key)
    
    database.log_action(
        current_user["user_id"],
        current_user["username"],
        "restart-frontend",
        repo_key,
        result.get("output", "")[:300],
        "success" if result["success"] else "failed"
    )
    
    return result

@app.post("/api/repos/{repo_key}/frontend/restart-clean")
def restart_frontend_clean(repo_key: str, current_user: dict = Depends(auth_service.get_current_user)):
    """Перезапуск фронтенда с очисткой кэша .next (для dev и prod)"""
    result = git_service.frontend_restart_with_clean_cache(repo_key)
    
    database.log_action(
        current_user["user_id"],
        current_user["username"],
        "restart-frontend-clean",
        repo_key,
        result.get("output", "")[:300],
        "success" if result["success"] else "failed"
    )
    
    return result

@app.post("/api/repos/{repo_key}/frontend/rebuild")
def rebuild_frontend(repo_key: str, clean_cache: bool = False, current_user: dict = Depends(auth_service.get_current_user)):
    """Пересобрать фронтенд и перезапустить (только для prod режима)"""
    result = git_service.frontend_rebuild(repo_key, clean_cache=clean_cache)
    
    database.log_action(
        current_user["user_id"],
        current_user["username"],
        "rebuild-frontend",
        repo_key,
        result.get("output", "")[:300],
        "success" if result["success"] else "failed"
    )
    
    return result

@app.post("/api/restart-api/{api_name}")
def restart_api(api_name: str, current_user: dict = Depends(auth_service.get_current_user)):
    """Перезапуск отдельного API процесса (prod или staging)"""
    if api_name not in ["prod", "staging"]:
        raise HTTPException(status_code=400, detail="Допустимые значения: prod, staging")
    
    result = git_service.pm2_restart_api(api_name)
    
    database.log_action(
        current_user["user_id"],
        current_user["username"],
        "restart_api",
        api_name,
        result.get("output", "")[:300],
        "success" if result["success"] else "failed"
    )
    
    return result

@app.post("/api/repos/{repo_key}/deploy")
def deploy_repo(repo_key: str, request: DeployRequest, current_user: dict = Depends(auth_service.get_current_user)):
    """Полный деплой: merge + build + restart"""
    result = git_service.deploy(repo_key, request.source_branch)
    
    database.log_action(
        current_user["user_id"],
        current_user["username"],
        "deploy",
        repo_key,
        f"source={request.source_branch or 'pull'}, steps={len(result.get('steps', []))}",
        "success" if result["success"] else "failed"
    )
    
    return result

@app.get("/api/repos/{repo_key}/diff/{source_branch}")
def get_diff(repo_key: str, source_branch: str, current_user: dict = Depends(auth_service.get_current_user)):
    """Получить diff между репозиторием и веткой"""
    return git_service.get_diff(repo_key, source_branch)

@app.post("/api/repos/{repo_key}/resolve-conflicts")
def resolve_conflicts(repo_key: str, request: ResolveConflictsRequest, current_user: dict = Depends(auth_service.get_current_user)):
    """Разрешить конфликты (ours/theirs) и завершить merge"""
    result = git_service.resolve_merge_conflicts(repo_key, request.files)
    
    database.log_action(
        current_user["user_id"],
        current_user["username"],
        "resolve_conflicts",
        repo_key,
        result.get("message") or result.get("error", ""),
        "success" if result.get("success") else "failed"
    )
    
    return result

@app.post("/api/repos/{repo_key}/merge-abort")
def merge_abort(repo_key: str, request: MergeAbortRequest, current_user: dict = Depends(auth_service.get_current_user)):
    """Отменить незавершённый merge (git merge --abort)"""
    result = git_service.merge_abort(repo_key)
    
    database.log_action(
        current_user["user_id"],
        current_user["username"],
        "merge_abort",
        repo_key,
        result.get("message") or result.get("error", ""),
        "success" if result.get("success") else "failed"
    )
    
    return result

@app.get("/api/repos/{repo_key}/commits")
def get_commits(repo_key: str, limit: int = 20, current_user: dict = Depends(auth_service.get_current_user)):
    """Получить список последних коммитов"""
    return git_service.get_commits(repo_key, limit)

@app.get("/api/repos/{repo_key}/commit-diff/{commit_hash}")
def get_commit_diff(repo_key: str, commit_hash: str, current_user: dict = Depends(auth_service.get_current_user)):
    """Получить diff между текущим коммитом и указанным"""
    return git_service.get_commit_diff(repo_key, commit_hash)

class ResetRequest(BaseModel):
    commit_hash: str

@app.post("/api/repos/{repo_key}/reset")
def reset_to_commit(repo_key: str, request: ResetRequest, current_user: dict = Depends(auth_service.get_current_user)):
    """Откатиться к указанному коммиту"""
    result = git_service.git_reset_to_commit(repo_key, request.commit_hash)
    
    database.log_action(
        current_user["user_id"],
        current_user["username"],
        "reset",
        repo_key,
        f"reset to {request.commit_hash}: {result.get('output', '')[:300]}",
        "success" if result["success"] else "failed"
    )
    
    return result

# ==================== DISCARD CHANGES ====================

class DiscardRequest(BaseModel):
    include_untracked: bool = False

class DiscardFileRequest(BaseModel):
    file_path: str

@app.post("/api/repos/{repo_key}/discard-all")
def discard_all_changes(repo_key: str, request: DiscardRequest = DiscardRequest(), current_user: dict = Depends(auth_service.get_current_user)):
    """Отменить все незакоммиченные изменения"""
    result = git_service.discard_all_changes(repo_key, request.include_untracked)
    
    database.log_action(
        current_user["user_id"],
        current_user["username"],
        "discard_all",
        repo_key,
        f"include_untracked={request.include_untracked}",
        "success" if result["success"] else "failed"
    )
    
    return result

@app.post("/api/repos/{repo_key}/discard-file")
def discard_file_changes(repo_key: str, request: DiscardFileRequest, current_user: dict = Depends(auth_service.get_current_user)):
    """Отменить изменения в конкретном файле"""
    result = git_service.discard_file_changes(repo_key, request.file_path)
    
    database.log_action(
        current_user["user_id"],
        current_user["username"],
        "discard_file",
        repo_key,
        f"file={request.file_path}",
        "success" if result["success"] else "failed"
    )
    
    return result

# ==================== STANDALONE PROJECTS ====================

@app.get("/api/standalone-projects")
def get_standalone_projects(current_user: dict = Depends(auth_service.get_current_user)):
    """Получить список standalone-проектов (не входящих в основной Git Flow)"""
    import concurrent.futures
    
    projects = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
        futures = {executor.submit(git_service.get_repo_status, key): key for key in STANDALONE_PROJECTS}
        for future in concurrent.futures.as_completed(futures):
            status = future.result()
            key = futures[future]
            proj_config = STANDALONE_PROJECTS[key]
            status["description"] = proj_config.get("description", "")
            status["github_url"] = proj_config.get("github_url", "")
            projects.append(status)
    
    return {"projects": projects}

# ==================== LOGS ====================

@app.get("/api/logs")
def get_logs(limit: int = 50, current_user: dict = Depends(auth_service.get_current_user)):
    """Получить логи операций"""
    logs = database.get_logs(limit)
    return {"logs": logs}

@app.get("/api/repos/{repo_key}/pm2-logs/{pm2_name}")
def get_pm2_logs(repo_key: str, pm2_name: str, lines: int = 100, current_user: dict = Depends(auth_service.get_current_user)):
    """Получить PM2 логи для конкретного процесса"""
    if repo_key not in REPOS and repo_key not in STANDALONE_PROJECTS:
        raise HTTPException(status_code=404, detail=f"Репозиторий {repo_key} не найден")
    
    # Проверяем что процесс принадлежит репозиторию
    repo = REPOS.get(repo_key) or STANDALONE_PROJECTS.get(repo_key)
    if pm2_name not in repo.get("pm2_names", []):
        raise HTTPException(status_code=403, detail=f"Процесс {pm2_name} не принадлежит репозиторию {repo_key}")
    
    result = git_service.get_pm2_logs(pm2_name, lines)
    
    database.log_action(
        current_user["user_id"],
        current_user["username"],
        "view_pm2_logs",
        repo_key,
        f"pm2_name={pm2_name}, lines={lines}",
        "success" if result["success"] else "failed"
    )
    
    return result

# ==================== PUSH NOTIFICATIONS TESTING ====================

class TestPushRequest(BaseModel):
    user_id: int
    title: str = "Тест от системы"
    body: str = "Тестовое уведомление"

@app.get("/api/push/subscriptions")
def get_push_subscriptions(current_user: dict = Depends(auth_service.get_current_user)):
    """Получить список всех push-подписок"""
    import sys
    sys.path.insert(0, '/home/adminvm/ai_chaban2')
    
    try:
        from sqlalchemy import text, create_engine
        import os
        
        # Подключаемся к БД ai_chaban2
        db_url = f"postgresql://ai_user:{os.getenv('AI_CHABAN_DB_PASS', 'SuperStrongPassword123')}@127.0.0.1:6432/milk"
        engine = create_engine(db_url)
        
        with engine.connect() as conn:
            result = conn.execute(text("""
                SELECT 
                    ps.id,
                    ps.user_id,
                    m.name as user_name,
                    m.account as user_account,
                    CASE WHEN ps.endpoint LIKE '%apple%' THEN 'iOS' 
                         WHEN ps.endpoint LIKE '%fcm%' THEN 'FCM/Android/Windows' 
                         ELSE 'Other' END as platform,
                    ps.device_info,
                    ps.is_active,
                    ps.created_at
                FROM push_subscriptions ps
                LEFT JOIN managers m ON m.id = ps.user_id
                WHERE ps.is_active = TRUE
                ORDER BY ps.created_at DESC
            """)).fetchall()
            
            subscriptions = []
            for row in result:
                subscriptions.append({
                    "id": row.id,
                    "user_id": row.user_id,
                    "user_name": row.user_name,
                    "user_account": row.user_account,
                    "platform": row.platform,
                    "device_info": row.device_info,
                    "is_active": row.is_active,
                    "created_at": row.created_at.isoformat() if row.created_at else None
                })
            
            return {"success": True, "subscriptions": subscriptions, "count": len(subscriptions)}
            
    except Exception as e:
        return {"success": False, "error": str(e)}

@app.post("/api/push/test")
def send_test_push(request: TestPushRequest, current_user: dict = Depends(auth_service.get_current_user)):
    """Отправить тестовый push пользователю от системы"""
    import sys
    sys.path.insert(0, '/home/adminvm/ai_chaban2')
    
    try:
        import json
        from pywebpush import webpush, WebPushException
        from sqlalchemy import text, create_engine
        from urllib.parse import urlparse
        import os
        
        VAPID_PRIVATE_KEY = "9iaXVplfXP0ZFvBXnPx4kBjKyYezF8hvsCjIMA9XEog"
        
        db_url = f"postgresql://ai_user:{os.getenv('AI_CHABAN_DB_PASS', 'SuperStrongPassword123')}@127.0.0.1:6432/milk"
        engine = create_engine(db_url)
        
        results = []
        
        with engine.connect() as conn:
            subs = conn.execute(text("""
                SELECT id, endpoint, p256dh, auth, device_info
                FROM push_subscriptions 
                WHERE user_id = :user_id AND is_active = TRUE
            """), {"user_id": request.user_id}).fetchall()
            
            if not subs:
                return {"success": False, "error": f"Нет активных подписок для user_id={request.user_id}"}
            
            payload = json.dumps({
                "title": request.title,
                "body": request.body,
                "icon": "/icons/icon-192.png",
                "badge": "/icons/badge-72.png",
                "tag": f"system-test-{request.user_id}",
                "data": {"type": "system_test", "user_id": request.user_id}
            })
            
            for sub in subs:
                subscription = {
                    "endpoint": sub.endpoint,
                    "keys": {"p256dh": sub.p256dh, "auth": sub.auth}
                }
                
                # Динамический aud
                parsed = urlparse(sub.endpoint)
                aud = f"{parsed.scheme}://{parsed.netloc}"
                platform = "iOS" if "apple" in sub.endpoint.lower() else "FCM"
                
                claims = {"sub": "mailto:support@aimobile.ru", "aud": aud}
                
                try:
                    webpush(
                        subscription_info=subscription,
                        data=payload,
                        vapid_private_key=VAPID_PRIVATE_KEY,
                        vapid_claims=claims
                    )
                    results.append({
                        "id": sub.id,
                        "platform": platform,
                        "device": sub.device_info,
                        "status": "success"
                    })
                except WebPushException as e:
                    status_code = e.response.status_code if e.response else "N/A"
                    error_body = e.response.text[:200] if e.response else str(e)
                    results.append({
                        "id": sub.id,
                        "platform": platform,
                        "device": sub.device_info,
                        "status": "failed",
                        "error_code": status_code,
                        "error": error_body
                    })
        
        success_count = sum(1 for r in results if r["status"] == "success")
        
        # Логируем действие (если есть id пользователя)
        try:
            if current_user.get("id"):
                database.log_action(
                    current_user["id"],
                    current_user["username"],
                    "send_test_push",
                    "push_test",
                    f"user_id={request.user_id}, title={request.title}",
                    f"{success_count}/{len(results)} успешно"
                )
        except Exception:
            pass  # Логирование не критично
        
        return {
            "success": True,
            "user_id": request.user_id,
            "total": len(results),
            "success_count": success_count,
            "failed_count": len(results) - success_count,
            "results": results
        }
        
    except Exception as e:
        import traceback
        return {"success": False, "error": str(e), "traceback": traceback.format_exc()}

@app.get("/api/push/users")
def get_users_with_push(current_user: dict = Depends(auth_service.get_current_user)):
    """Получить список пользователей с push-подписками"""
    import sys
    sys.path.insert(0, '/home/adminvm/ai_chaban2')
    
    try:
        from sqlalchemy import text, create_engine
        import os
        
        db_url = f"postgresql://ai_user:{os.getenv('AI_CHABAN_DB_PASS', 'SuperStrongPassword123')}@127.0.0.1:6432/milk"
        engine = create_engine(db_url)
        
        with engine.connect() as conn:
            result = conn.execute(text("""
                SELECT 
                    m.id,
                    m.name,
                    m.account,
                    m.role,
                    COUNT(ps.id) as subscription_count,
                    STRING_AGG(DISTINCT 
                        CASE WHEN ps.endpoint LIKE '%apple%' THEN 'iOS' 
                             WHEN ps.endpoint LIKE '%fcm%' THEN 'FCM' 
                             ELSE 'Other' END, ', ') as platforms
                FROM managers m
                INNER JOIN push_subscriptions ps ON ps.user_id = m.id AND ps.is_active = TRUE
                GROUP BY m.id, m.name, m.account, m.role
                ORDER BY m.name
            """)).fetchall()
            
            users = []
            for row in result:
                users.append({
                    "id": row.id,
                    "name": row.name,
                    "account": row.account,
                    "role": row.role,
                    "subscription_count": row.subscription_count,
                    "platforms": row.platforms
                })
            
            return {"success": True, "users": users, "count": len(users)}
            
    except Exception as e:
        return {"success": False, "error": str(e)}

# ==================== STARTUP ====================

@app.on_event("startup")
async def startup():
    """Инициализация при запуске"""
    print("🚀 Git Flow Panel API запускается...")
    database.init_tables()
    print("✅ Таблицы базы данных инициализированы")

@app.get("/api/health")
async def health():
    """Health check"""
    return {"status": "ok", "service": "git-flow-panel-api"}

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=9001)

