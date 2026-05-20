"""Сервис для работы с Git и PM2"""

import subprocess
import os
import shlex
import re
from typing import Dict, Any, Optional, List, Tuple
from config import REPOS, STANDALONE_PROJECTS

# Объединённый словарь всех репозиториев
ALL_REPOS = {**REPOS, **STANDALONE_PROJECTS}


def _get_all_repos() -> Dict[str, Any]:
    """Получить объединённый словарь всех репозиториев (основные + standalone)"""
    all_repos = dict(REPOS)
    all_repos.update(STANDALONE_PROJECTS)
    return all_repos


def _find_repo(repo_key: str) -> Optional[Dict[str, Any]]:
    """Найти репозиторий по ключу (среди основных и standalone)"""
    if repo_key in REPOS:
        return REPOS[repo_key]
    if repo_key in STANDALONE_PROJECTS:
        return STANDALONE_PROJECTS[repo_key]
    return None


def run_command(cmd: str, cwd: str = None) -> Dict[str, Any]:
    """Выполнить команду и вернуть результат"""
    # TODO(security): shell=True допустим только для internal tooling.
    # Нужен постепенный рефакторинг на subprocess.run([...], shell=False).
    try:
        result = subprocess.run(
            cmd,
            shell=True,
            cwd=cwd,
            capture_output=True,
            text=True,
            timeout=120
        )
        return {
            "success": result.returncode == 0,
            "stdout": result.stdout.strip(),
            "stderr": result.stderr.strip(),
            "returncode": result.returncode,
            "command": cmd,
            "cwd": cwd
        }
    except subprocess.TimeoutExpired:
        return {
            "success": False,
            "stdout": "",
            "stderr": "Команда превысила таймаут (120 сек)",
            "returncode": -1,
            "command": cmd,
            "cwd": cwd
        }
    except Exception as e:
        return {
            "success": False,
            "stdout": "",
            "stderr": str(e),
            "returncode": -1,
            "command": cmd,
            "cwd": cwd
        }




def validate_branch_name(branch: str) -> str:
    """Валидирует имя ветки для безопасного использования в git-командах."""
    if not isinstance(branch, str):
        raise ValueError("Некорректное имя ветки")
    branch = branch.strip()
    if not branch or not re.fullmatch(r"[A-Za-z0-9._/-]+", branch):
        raise ValueError("Некорректное имя ветки")
    if branch.startswith("-") or ".." in branch or branch.endswith(".lock"):
        raise ValueError("Некорректное имя ветки")
    return branch

def validate_commit_hash(commit_hash: str) -> str:
    """Валидирует commit hash (7-40 hex)."""
    if not isinstance(commit_hash, str):
        raise ValueError("Некорректный хеш коммита")
    commit_hash = commit_hash.strip()
    if not re.fullmatch(r"[0-9a-fA-F]{7,40}", commit_hash):
        raise ValueError("Некорректный хеш коммита")
    return commit_hash

def clamp_int(value, default, min_value, max_value) -> int:
    """Преобразует к int и ограничивает диапазоном."""
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        parsed = int(default)
    return max(min_value, min(max_value, parsed))


def _parse_conflict_blocks(content: str, ours_label: str, theirs_label: str) -> List[Dict[str, Any]]:
    """Парсит конфликтные блоки из файла с маркерами конфликтов."""
    import re
    
    blocks = []
    lines = content.split('\n')
    
    i = 0
    block_num = 0
    
    while i < len(lines):
        line = lines[i]
        
        # Ищем начало конфликта
        if line.startswith('<<<<<<<'):
            block_num += 1
            conflict_start = i
            ours_start = i + 1
            ours_lines = []
            theirs_lines = []
            separator_idx = None
            conflict_end = None
            
            # Собираем ours часть
            j = i + 1
            while j < len(lines):
                if lines[j].startswith('======='):
                    separator_idx = j
                    break
                ours_lines.append(lines[j])
                j += 1
            
            if separator_idx is None:
                i += 1
                continue
            
            # Собираем theirs часть
            k = separator_idx + 1
            while k < len(lines):
                if lines[k].startswith('>>>>>>>'):
                    conflict_end = k
                    break
                theirs_lines.append(lines[k])
                k += 1
            
            if conflict_end is None:
                i += 1
                continue
            
            # Получаем контекст (несколько строк до и после)
            context_before = []
            for ctx_idx in range(max(0, conflict_start - 3), conflict_start):
                context_before.append(lines[ctx_idx])
            
            context_after = []
            for ctx_idx in range(conflict_end + 1, min(len(lines), conflict_end + 4)):
                context_after.append(lines[ctx_idx])
            
            blocks.append({
                "block_num": block_num,
                "line_start": conflict_start + 1,  # 1-indexed
                "line_end": conflict_end + 1,
                "ours": '\n'.join(ours_lines),
                "theirs": '\n'.join(theirs_lines),
                "context_before": '\n'.join(context_before),
                "context_after": '\n'.join(context_after),
                "ours_lines_count": len(ours_lines),
                "theirs_lines_count": len(theirs_lines),
            })
            
            i = conflict_end + 1
        else:
            i += 1
    
    return blocks


def _get_conflicts(path: str) -> Tuple[List[Dict[str, Any]], str, str]:
    """Получить список конфликтующих файлов и содержимое ours/theirs."""
    # Используем git diff для поиска неразрешенных конфликтов
    unmerged = run_command("git diff --name-only --diff-filter=U", cwd=path)
    files: List[Dict[str, Any]] = []
    
    # Если нет незавершенного merge, проверяем через git status
    if not unmerged["success"] or not unmerged["stdout"]:
        # Проверяем, есть ли вообще незавершенный merge
        merge_head = run_command("test -f .git/MERGE_HEAD && echo 'yes' || echo 'no'", cwd=path)
        if not merge_head["success"] or merge_head["stdout"].strip() != "yes":
            return files, "", ""
        # Если merge есть, но конфликтов нет в diff, пробуем через ls-files
        unmerged = run_command("git ls-files -u | cut -f 2 | sort -u", cwd=path)
        if not unmerged["success"] or not unmerged["stdout"]:
            return files, "", ""

    ours_label = "ours"
    theirs_label = "theirs"

    # Определяем текущую и сливаемую ветки
    current_branch = run_command("git branch --show-current", cwd=path)
    if current_branch["success"] and current_branch["stdout"]:
        ours_label = current_branch["stdout"].strip()

    # Пробуем получить имя сливаемой ветки из MERGE_HEAD
    merge_head = run_command("cat .git/MERGE_HEAD 2>/dev/null | head -1", cwd=path)
    if merge_head["success"] and merge_head["stdout"]:
        merge_commit = merge_head["stdout"].strip()
        merge_branch = run_command(f"git name-rev --name-only {merge_commit} 2>/dev/null", cwd=path)
        if merge_branch["success"] and merge_branch["stdout"]:
            branch_name = merge_branch["stdout"].strip()
            if "origin/" in branch_name:
                theirs_label = branch_name.replace("origin/", "")
            else:
                theirs_label = branch_name
        else:
            # Пробуем через git log
            merge_ref = run_command(f"git log --oneline -1 {merge_commit} --format='%D' 2>/dev/null", cwd=path)
            if merge_ref["success"] and merge_ref["stdout"]:
                refs = merge_ref["stdout"].strip()
                if "origin/" in refs:
                    import re
                    match = re.search(r'origin/([^,]+)', refs)
                    if match:
                        theirs_label = match.group(1)
    
    if theirs_label == "theirs":
        theirs_label = "incoming"

    # Получаем список конфликтующих файлов через git diff
    conflict_files = []
    if unmerged["success"] and unmerged["stdout"]:
        for line in unmerged["stdout"].split("\n"):
            if line.strip():
                conflict_files.append(line.strip())
    
    # Если через diff не нашли, пробуем через ls-files
    if not conflict_files:
        ls_files = run_command("git ls-files -u | awk '{print $4}' | sort -u", cwd=path)
        if ls_files["success"] and ls_files["stdout"]:
            for line in ls_files["stdout"].split("\n"):
                if line.strip():
                    conflict_files.append(line.strip())
    
    for file_path in conflict_files:
        if not file_path:
            continue
        
        # Получаем статус файла через ls-files
        ls_result = run_command(f"git ls-files -u {shlex.quote(file_path)}", cwd=path)
        status_code = "UU"  # По умолчанию Unmerged, both modified
        if ls_result["success"] and ls_result["stdout"]:
            # Формат: 100644 2abc123... 1  path/to/file
            # Проверяем наличие stage 2 (ours) и stage 3 (theirs)
            if " 2 " in ls_result["stdout"] and " 3 " in ls_result["stdout"]:
                status_code = "UU"  # Unmerged, both modified
            elif " 2 " in ls_result["stdout"]:
                status_code = "DU"  # Deleted by us
            elif " 3 " in ls_result["stdout"]:
                status_code = "UD"  # Deleted by them

        # Получаем содержимое ours/theirs через staged версии (stage 2 и stage 3)
        ours_content = run_command(f"git show :2:{shlex.quote(file_path)} 2>/dev/null", cwd=path)
        theirs_content = run_command(f"git show :3:{shlex.quote(file_path)} 2>/dev/null", cwd=path)
        
        # Получаем текущее содержимое файла с маркерами конфликтов
        working_content = run_command(f"cat {shlex.quote(file_path)} 2>/dev/null", cwd=path)
        
        # Парсим конфликтные блоки
        conflict_blocks = []
        if working_content["success"] and working_content["stdout"]:
            conflict_blocks = _parse_conflict_blocks(
                working_content["stdout"], 
                ours_label, 
                theirs_label
            )
        
        # Получаем unified diff между ours и theirs
        diff_result = run_command(
            f"git diff --no-index --no-color :2:{shlex.quote(file_path)} :3:{shlex.quote(file_path)} 2>/dev/null || true",
            cwd=path
        )
        # Альтернативный способ получить diff
        if not diff_result["stdout"]:
            diff_result = run_command(
                f"diff -u <(git show :2:{shlex.quote(file_path)} 2>/dev/null) <(git show :3:{shlex.quote(file_path)} 2>/dev/null) 2>/dev/null || true",
                cwd=path
            )

        def _prepare_content(res: Dict[str, Any]) -> str:
            txt = res["stdout"] or res["stderr"] or ""
            if len(txt) > 12000:
                return txt[:12000] + "\n...truncated..."
            return txt

        files.append({
            "file": file_path,
            "status": status_code,
            "ours": _prepare_content(ours_content),
            "theirs": _prepare_content(theirs_content),
            "conflict_blocks": conflict_blocks,
            "blocks_count": len(conflict_blocks),
            "unified_diff": _prepare_content(diff_result) if diff_result["stdout"] else None,
        })

    return files, ours_label, theirs_label

def _should_exclude_file(filepath: str) -> bool:
    """Проверяет, нужно ли исключить файл из подсчета различий (venv, node_modules, .next и т.д.)"""
    exclude_patterns = [
        'venv/',
        '.venv/',
        'api/venv/',
        'api/.venv/',
        'node_modules/',
        '.next/',
        'frontend/.next/',
        'frontend-prod/.next/',
        '__pycache__/',
        '.pyc',
        '.pyo',
        '.pyd',
        '.git/',
        '.idea/',
        '.vscode/',
        'dist/',
        'build/',
        '.cache/',
    ]
    filepath_lower = filepath.lower()
    for pattern in exclude_patterns:
        if pattern in filepath_lower:
            return True
    return False

def get_repo_status(repo_key: str) -> Dict[str, Any]:
    """Получить статус репозитория"""
    if repo_key not in ALL_REPOS:
        return {"error": f"Репозиторий {repo_key} не найден"}
    
    repo = ALL_REPOS[repo_key]
    path = repo["path"]
    
    if not os.path.exists(path):
        return {"error": f"Путь {path} не существует"}
    
    # Текущая ветка
    branch_result = run_command("git branch --show-current", cwd=path)
    current_branch = branch_result["stdout"] if branch_result["success"] else "unknown"
    
    # Последний коммит
    commit_result = run_command("git log --oneline -1", cwd=path)
    last_commit = commit_result["stdout"] if commit_result["success"] else "unknown"
    
    # Хеш коммита
    hash_result = run_command("git rev-parse HEAD", cwd=path)
    commit_hash = hash_result["stdout"][:7] if hash_result["success"] else "unknown"
    
    # Fetch для проверки статуса (с таймаутом и в фоне, не ждём результата)
    # Используем короткий таймаут чтобы не блокировать
    run_command("timeout 5 git fetch origin --quiet 2>/dev/null || true", cwd=path)
    
    # Статус относительно origin (с fallback если fetch не успел)
    ahead_result = run_command(f"git rev-list --count origin/{current_branch}..HEAD 2>/dev/null || echo 0", cwd=path)
    behind_result = run_command(f"git rev-list --count HEAD..origin/{current_branch} 2>/dev/null || echo 0", cwd=path)
    
    ahead = int(ahead_result["stdout"]) if ahead_result["success"] and ahead_result["stdout"].isdigit() else 0
    behind = int(behind_result["stdout"]) if behind_result["success"] and behind_result["stdout"].isdigit() else 0
    
    # Статус относительно main (для preview и staging проектов)
    ahead_main = 0
    behind_main = 0
    synced_with_main = True
    diff_with_main = None
    
    # Статус относительно staging (только для preview проектов)
    ahead_staging = 0
    behind_staging = 0
    synced_with_staging = True
    diff_with_staging = None
    
    if repo_key in ["staging", "admin", "rustam", "shahin", "astemir"]:
        # Проверяем различия с main
        ahead_main_result = run_command(f"git rev-list --count origin/main..HEAD 2>/dev/null || echo 0", cwd=path)
        behind_main_result = run_command(f"git rev-list --count HEAD..origin/main 2>/dev/null || echo 0", cwd=path)
        
        ahead_main = int(ahead_main_result["stdout"]) if ahead_main_result["success"] and ahead_main_result["stdout"].isdigit() else 0
        behind_main = int(behind_main_result["stdout"]) if behind_main_result["success"] and behind_main_result["stdout"].isdigit() else 0
        synced_with_main = ahead_main == 0 and behind_main == 0
        
        # Получаем статистику изменений с main
        if not synced_with_main:
            # Объединяем diff в обе стороны для полной картины
            # 1. Файлы, которые есть в preview, но которых нет/изменены в main
            diff_ahead_result = run_command("git diff --name-status origin/main...HEAD 2>/dev/null", cwd=path)
            # 2. Файлы, которые есть в main, но которых нет/изменены в preview
            diff_behind_result = run_command("git diff --name-status HEAD...origin/main 2>/dev/null", cwd=path)
            
            files = []
            files_set = set()  # Для избежания дубликатов
            
            # Обрабатываем файлы из preview (впереди main) - изменения в preview
            files_in_preview = []
            if diff_ahead_result["success"] and diff_ahead_result["stdout"]:
                for line in diff_ahead_result["stdout"].strip().split("\n"):
                    if line.strip():
                        parts = line.split("\t", 1)
                        if len(parts) == 2:
                            status = parts[0]
                            filepath = parts[1]
                            # Пропускаем служебные файлы
                            if _should_exclude_file(filepath):
                                continue
                            if filepath not in files_set:
                                files_set.add(filepath)
                                files_in_preview.append({"status": status, "file": filepath})
                                if status.startswith('A'):
                                    files.append({"status": "A", "file": filepath, "source": "preview"})
                                elif status.startswith('D'):
                                    files.append({"status": "D", "file": filepath, "source": "preview"})
                                else:
                                    files.append({"status": "M", "file": filepath, "source": "preview"})
            
            # Обрабатываем файлы из main (позади main) - изменения в main
            files_in_main = []
            if diff_behind_result["success"] and diff_behind_result["stdout"]:
                for line in diff_behind_result["stdout"].strip().split("\n"):
                    if line.strip():
                        parts = line.split("\t", 1)
                        if len(parts) == 2:
                            status = parts[0]
                            filepath = parts[1]
                            # Пропускаем служебные файлы
                            if _should_exclude_file(filepath):
                                continue
                            if filepath not in files_set:
                                files_set.add(filepath)
                                files_in_main.append({"status": status, "file": filepath})
                                # Для файлов из main, которых нет в preview
                                if status.startswith('A'):
                                    files.append({"status": "D", "file": filepath, "source": "main"})  # В main есть, в preview нет
                                elif status.startswith('D'):
                                    files.append({"status": "A", "file": filepath, "source": "main"})  # В main нет, в preview есть
                                else:
                                    files.append({"status": "M", "file": filepath, "source": "main"})
            
            # Статистика изменений (объединенная)
            stat_ahead = run_command("git diff --stat origin/main...HEAD 2>/dev/null | tail -1", cwd=path)
            stat_behind = run_command("git diff --stat HEAD...origin/main 2>/dev/null | tail -1", cwd=path)
            stats = []
            if stat_ahead["success"] and stat_ahead["stdout"]:
                stats.append(stat_ahead["stdout"].strip())
            if stat_behind["success"] and stat_behind["stdout"]:
                stats.append(stat_behind["stdout"].strip())
            diff_stat = " | ".join(stats) if stats else None
            
            diff_with_main = {
                "stat": diff_stat,
                "files": files,  # Возвращаем все файлы для модального окна
                "files_count": len(files),
                "files_in_preview": len(files_in_preview),  # Файлы, измененные в preview
                "files_in_main": len(files_in_main)  # Файлы, измененные в main
            }
    
    # Статус относительно staging (только для preview проектов, не staging)
    if repo_key in ["admin", "rustam", "shahin", "astemir"]:
        # Проверяем различия со staging
        ahead_staging_result = run_command(f"git rev-list --count origin/staging..HEAD 2>/dev/null || echo 0", cwd=path)
        behind_staging_result = run_command(f"git rev-list --count HEAD..origin/staging 2>/dev/null || echo 0", cwd=path)
        
        ahead_staging = int(ahead_staging_result["stdout"]) if ahead_staging_result["success"] and ahead_staging_result["stdout"].isdigit() else 0
        behind_staging = int(behind_staging_result["stdout"]) if behind_staging_result["success"] and behind_staging_result["stdout"].isdigit() else 0
        synced_with_staging = ahead_staging == 0 and behind_staging == 0
        
        # Получаем статистику изменений со staging
        if not synced_with_staging:
            # Объединяем diff в обе стороны для полной картины
            diff_ahead_result = run_command("git diff --name-status origin/staging...HEAD 2>/dev/null", cwd=path)
            diff_behind_result = run_command("git diff --name-status HEAD...origin/staging 2>/dev/null", cwd=path)
            
            files_staging = []
            files_set_staging = set()
            
            # Файлы из preview (впереди staging)
            files_in_preview_staging = []
            if diff_ahead_result["success"] and diff_ahead_result["stdout"]:
                for line in diff_ahead_result["stdout"].strip().split("\n"):
                    if line.strip():
                        parts = line.split("\t", 1)
                        if len(parts) == 2:
                            status = parts[0]
                            filepath = parts[1]
                            # Пропускаем служебные файлы
                            if _should_exclude_file(filepath):
                                continue
                            if filepath not in files_set_staging:
                                files_set_staging.add(filepath)
                                files_in_preview_staging.append({"status": status, "file": filepath})
                                if status.startswith('A'):
                                    files_staging.append({"status": "A", "file": filepath, "source": "preview"})
                                elif status.startswith('D'):
                                    files_staging.append({"status": "D", "file": filepath, "source": "preview"})
                                else:
                                    files_staging.append({"status": "M", "file": filepath, "source": "preview"})
            
            # Файлы из staging (позади staging)
            files_in_staging = []
            if diff_behind_result["success"] and diff_behind_result["stdout"]:
                for line in diff_behind_result["stdout"].strip().split("\n"):
                    if line.strip():
                        parts = line.split("\t", 1)
                        if len(parts) == 2:
                            status = parts[0]
                            filepath = parts[1]
                            # Пропускаем служебные файлы
                            if _should_exclude_file(filepath):
                                continue
                            if filepath not in files_set_staging:
                                files_set_staging.add(filepath)
                                files_in_staging.append({"status": status, "file": filepath})
                                if status.startswith('A'):
                                    files_staging.append({"status": "D", "file": filepath, "source": "staging"})
                                elif status.startswith('D'):
                                    files_staging.append({"status": "A", "file": filepath, "source": "staging"})
                                else:
                                    files_staging.append({"status": "M", "file": filepath, "source": "staging"})
            
            diff_with_staging = {
                "files": files_staging,
                "files_count": len(files_staging),
                "files_in_preview": len(files_in_preview_staging),
                "files_in_staging": len(files_in_staging)
            }
    
    # Незакоммиченные изменения
    status_result = run_command("git status --porcelain | wc -l", cwd=path)
    uncommitted = int(status_result["stdout"]) if status_result["success"] and status_result["stdout"].isdigit() else 0
    
    # Статус PM2
    pm2_status = []
    for pm2_name in repo.get("pm2_names", []):
        pm2_result = run_command(f"pm2 describe {pm2_name} 2>/dev/null | grep status | head -1 | awk '{{print $4}}'")
        status = pm2_result["stdout"].strip("│ ") if pm2_result["success"] else "unknown"
        pm2_status.append({"name": pm2_name, "status": status})
    
    # HTTP проверка (быстрая, с коротким таймаутом)
    port = repo.get("port")
    http_status = "unknown"
    if port:
        http_result = run_command(f"curl -s -o /dev/null -w '%{{http_code}}' http://localhost:{port} --connect-timeout 1 --max-time 1 2>/dev/null || echo error")
        http_status = http_result["stdout"].strip() if http_result["success"] and http_result["stdout"].strip() else "error"
    
    return {
        "key": repo_key,
        "name": repo["name"],
        "path": path,
        "branch": current_branch,
        "target_branch": repo["branch"],
        "last_commit": last_commit,
        "commit_hash": commit_hash,
        "ahead": ahead,
        "behind": behind,
        "ahead_main": ahead_main,
        "behind_main": behind_main,
        "diff_with_main": diff_with_main,
        "uncommitted": uncommitted,
        "pm2": pm2_status,
        "http_status": http_status,
        "port": port,
        "color": repo.get("color", "#6B7280"),
        "synced": ahead == 0 and behind == 0,
        "synced_with_main": synced_with_main,
        "ahead_staging": ahead_staging,
        "behind_staging": behind_staging,
        "synced_with_staging": synced_with_staging,
        "diff_with_staging": diff_with_staging
    }


def get_uncommitted_details(repo_key: str) -> Dict[str, Any]:
    """Вернуть список незакоммиченных файлов с diff по каждому"""
    if repo_key not in ALL_REPOS:
        return {"success": False, "error": f"Репозиторий {repo_key} не найден"}

    path = ALL_REPOS[repo_key]["path"]
    status_result = run_command("git status --porcelain", cwd=path)
    if not status_result["success"]:
        return {"success": False, "error": status_result["stderr"] or "Не удалось получить статус репозитория"}

    files: List[Dict[str, Any]] = []
    import shlex

    for line in status_result["stdout"].splitlines():
        if not line.strip():
            continue

        # Парсим формат git status --porcelain: "XY path" или "XY old -> new"
        # Первые 2 символа - статус (staging + working tree), затем пробел(ы), затем путь
        # Примеры: " M file.txt", "M  file.txt", "MM file.txt", "?? file.txt"
        if len(line) < 3:
            continue
        
        status = line[:2]  # Берем оба символа статуса (может быть пробел)
        
        # Находим путь: ищем первый пробел после позиции 1 и берем всё после него
        # Пробел может быть на позиции 1 ("M file"), 2 (" M file") или 3 ("M  file")
        path_start_idx = -1
        for i in range(1, min(len(line), 5)):  # Проверяем позиции 1, 2, 3, 4
            if line[i] == ' ':
                path_start_idx = i + 1
                break
        
        if path_start_idx == -1 or path_start_idx >= len(line):
            continue
        
        raw_path = line[path_start_idx:].strip()  # Берем всё после пробела
        # Для переименований берём новое имя (после "->")
        if "->" in raw_path:
            raw_path = raw_path.split("->", 1)[-1].strip()
        if not raw_path:
            continue

        # Для untracked используем cat для показа содержимого, иначе обычный diff
        diff_text = ""
        status_clean = status.strip()  # Убираем пробелы для проверки
        if status_clean == "??":
            # Для новых файлов показываем содержимое
            cat_cmd = f"cat {shlex.quote(raw_path)}"
            cat_result = run_command(cat_cmd, cwd=path)
            if cat_result["success"] and cat_result["stdout"]:
                content = cat_result["stdout"]
                # Форматируем как diff для нового файла
                diff_text = f"--- /dev/null\n+++ {raw_path}\n@@ -0,0 +1,{len(content.splitlines())} @@\n"
                for content_line in content.splitlines():
                    diff_text += f"+{content_line}\n"
            else:
                # Если не удалось прочитать, пробуем diff --no-index
                diff_cmd = f"git diff --no-index --no-color /dev/null {shlex.quote(raw_path)} 2>&1"
                diff_result = run_command(diff_cmd, cwd=path)
                diff_text = diff_result["stdout"] or ""
        else:
            # Для измененных файлов используем обычный diff
            diff_cmd = f"git diff --no-color HEAD -- {shlex.quote(raw_path)}"
            diff_result = run_command(diff_cmd, cwd=path)
            if diff_result["success"]:
                diff_text = diff_result["stdout"] or ""
            else:
                # Если diff не удался, пробуем показать содержимое файла
                cat_cmd = f"cat {shlex.quote(raw_path)}"
                cat_result = run_command(cat_cmd, cwd=path)
                if cat_result["success"] and cat_result["stdout"]:
                    content = cat_result["stdout"]
                    diff_text = f"--- a/{raw_path}\n+++ b/{raw_path}\n@@ -1,0 +1,{len(content.splitlines())} @@\n"
                    for content_line in content.splitlines():
                        diff_text += f"+{content_line}\n"
        
        if diff_text and len(diff_text) > 20000:
            diff_text = diff_text[:20000] + "\n...diff truncated..."

        files.append({
            "status": status_clean or "?",
            "file": raw_path,
            "diff": diff_text
        })

    return {"success": True, "files": files}

def git_pull(repo_key: str) -> Dict[str, Any]:
    """Git pull для репозитория"""
    if repo_key not in ALL_REPOS:
        return {"success": False, "error": f"Репозиторий {repo_key} не найден"}
    
    path = ALL_REPOS[repo_key]["path"]
    cmd = "git pull origin $(git branch --show-current)"
    result = run_command(cmd, cwd=path)
    if not result["success"]:
        return {
            "success": False,
            "error": result["stderr"] or "Ошибка при pull",
            "output": result["stdout"] or result["stderr"],
            "command": result.get("command", cmd),
            "cwd": result.get("cwd", path),
            "returncode": result.get("returncode", -1)
        }
    return {
        "success": result["success"],
        "output": result["stdout"] or result["stderr"],
        "details": f"git pull в {repo_key}"
    }

def git_push(repo_key: str) -> Dict[str, Any]:
    """Git push для репозитория"""
    if repo_key not in ALL_REPOS:
        return {"success": False, "error": f"Репозиторий {repo_key} не найден"}
    
    path = ALL_REPOS[repo_key]["path"]
    
    # Получаем текущую ветку
    branch_cmd = "git branch --show-current"
    branch_result = run_command(branch_cmd, cwd=path)
    if not branch_result["success"]:
        return {
            "success": False,
            "error": branch_result["stderr"] or "Не удалось определить текущую ветку",
            "command": branch_result.get("command", branch_cmd),
            "cwd": branch_result.get("cwd", path)
        }
    
    current_branch = branch_result["stdout"].strip()
    if not current_branch:
        return {"success": False, "error": "Текущая ветка не определена"}
    
    # Push
    push_cmd = f"git push origin {current_branch}"
    result = run_command(push_cmd, cwd=path)
    if not result["success"]:
        return {
            "success": False,
            "error": result["stderr"] or "Ошибка при push",
            "output": result["stdout"] or result["stderr"],
            "command": result.get("command", push_cmd),
            "cwd": result.get("cwd", path),
            "returncode": result.get("returncode", -1)
        }
    return {
        "success": result["success"],
        "output": result["stdout"] or result["stderr"],
        "details": f"git push origin {current_branch} в {repo_key}"
    }

def git_force_push(repo_key: str) -> Dict[str, Any]:
    """Git force push для репозитория - перезаписывает удаленную ветку локальной версией"""
    if repo_key not in ALL_REPOS:
        return {"success": False, "error": f"Репозиторий {repo_key} не найден"}
    
    path = ALL_REPOS[repo_key]["path"]
    
    # Получаем текущую ветку
    branch_cmd = "git branch --show-current"
    branch_result = run_command(branch_cmd, cwd=path)
    if not branch_result["success"]:
        return {
            "success": False,
            "error": branch_result["stderr"] or "Не удалось определить текущую ветку",
            "command": branch_result.get("command", branch_cmd),
            "cwd": branch_result.get("cwd", path)
        }
    
    current_branch = branch_result["stdout"].strip()
    if not current_branch:
        return {"success": False, "error": "Текущая ветка не определена"}
    
    # Force Push
    push_cmd = f"git push origin {current_branch} --force"
    result = run_command(push_cmd, cwd=path)
    if not result["success"]:
        return {
            "success": False,
            "error": result["stderr"] or "Ошибка при force push",
            "output": result["stdout"] or result["stderr"],
            "command": result.get("command", push_cmd),
            "cwd": result.get("cwd", path),
            "returncode": result.get("returncode", -1)
        }
    return {
        "success": result["success"],
        "output": result["stdout"] or result["stderr"],
        "details": f"git push origin {current_branch} --force в {repo_key}"
    }

def git_commit(repo_key: str, message: str, files: Optional[List[str]] = None) -> Dict[str, Any]:
    """Git commit для репозитория"""
    if repo_key not in ALL_REPOS:
        return {"success": False, "error": f"Репозиторий {repo_key} не найден"}
    
    path = ALL_REPOS[repo_key]["path"]
    
    if not message or not message.strip():
        return {"success": False, "error": "Сообщение коммита не может быть пустым"}
    
    # Экранируем сообщение для shell
    import shlex
    safe_message = shlex.quote(message.strip())
    
    # Если указаны конкретные файлы - добавляем их, иначе добавляем все
    if files and len(files) > 0:
        # Добавляем конкретные файлы
        for file in files:
            add_cmd = f"git add {shlex.quote(file)}"
            add_result = run_command(add_cmd, cwd=path)
            if not add_result["success"]:
                return {
                    "success": False,
                    "error": f"Ошибка при добавлении файла {file}: {add_result['stderr']}",
                    "command": add_result.get("command", add_cmd),
                    "cwd": add_result.get("cwd", path),
                    "output": add_result["stderr"]
                }
    else:
        # Добавляем все изменения
        add_cmd = "git add -A"
        add_result = run_command(add_cmd, cwd=path)
        if not add_result["success"]:
            return {
                "success": False,
                "error": f"Ошибка при добавлении файлов: {add_result['stderr']}",
                "command": add_result.get("command", add_cmd),
                "cwd": add_result.get("cwd", path),
                "output": add_result["stderr"]
            }
    
    # Коммитим
    commit_cmd = f"git commit -m {safe_message}"
    commit_result = run_command(commit_cmd, cwd=path)
    
    if not commit_result["success"]:
        # Проверяем, может быть нет изменений для коммита
        if "nothing to commit" in commit_result["stderr"].lower():
            return {"success": False, "error": "Нет изменений для коммита"}
        return {
            "success": False,
            "error": commit_result["stderr"] or "Ошибка при коммите",
            "command": commit_result.get("command", commit_cmd),
            "cwd": commit_result.get("cwd", path),
            "output": commit_result["stderr"] or commit_result["stdout"],
            "returncode": commit_result.get("returncode", -1)
        }
    
    return {
        "success": True,
        "output": commit_result["stdout"],
        "details": f"git commit в {repo_key}: {message[:50]}"
    }

def git_merge(repo_key: str, source_branch: str) -> Dict[str, Any]:
    """Merge ветки в репозиторий"""
    try:
        source_branch = validate_branch_name(source_branch)
    except ValueError as e:
        return {"success": False, "error": str(e)}
    if repo_key not in ALL_REPOS:
        return {"success": False, "error": f"Репозиторий {repo_key} не найден"}
    
    path = ALL_REPOS[repo_key]["path"]
    
    # Fetch перед merge
    fetch_cmd = "git fetch origin"
    run_command(fetch_cmd, cwd=path)
    
    # Merge
    merge_cmd = f"git merge origin/{source_branch} --no-edit"
    result = run_command(merge_cmd, cwd=path)
    
    if result["success"]:
        # Push после успешного merge
        push_cmd = f"git push origin $(git branch --show-current)"
        push_result = run_command(push_cmd, cwd=path)
        if not push_result["success"]:
            return {
                "success": False,
                "error": push_result["stderr"] or "Ошибка при push после merge",
                "output": result["stdout"] + "\n" + (push_result["stderr"] or push_result["stdout"]),
                "command": push_result.get("command", push_cmd),
                "cwd": push_result.get("cwd", path),
                "returncode": push_result.get("returncode", -1)
            }
        return {
            "success": push_result["success"],
            "output": result["stdout"] + "\n" + push_result["stdout"],
            "details": f"merge origin/{source_branch} → {repo_key}, push"
        }

    # Проверяем конфликты
    conflicts, ours_label, theirs_label = _get_conflicts(path)
    if conflicts:
        return {
            "success": False,
            "conflict": True,
            "files": conflicts,
            "ours_label": ours_label,
            "theirs_label": source_branch,
            "output": result["stderr"] or result["stdout"],
            "error": result["stderr"] or "Конфликты при merge",
            "command": result.get("command", merge_cmd),
            "cwd": result.get("cwd", path),
            "returncode": result.get("returncode", -1),
            "details": f"Конфликты при merge origin/{source_branch} → {repo_key}"
        }
    
    return {
        "success": False,
        "error": result["stderr"] or "Ошибка при merge",
        "output": result["stderr"] or result["stdout"],
        "command": result.get("command", merge_cmd),
        "cwd": result.get("cwd", path),
        "returncode": result.get("returncode", -1),
        "details": f"Ошибка merge origin/{source_branch} → {repo_key}"
    }

def _is_frontend_dev_mode(repo_key: str) -> bool:
    """Определить, работает ли фронтенд в dev режиме"""
    if repo_key not in ALL_REPOS:
        return False
    
    pm2_names = ALL_REPOS[repo_key].get("pm2_names", [])
    # Фильтруем только фронтенд процессы
    frontend_names = [name for name in pm2_names if "frontend" in name.lower() or "web" in name.lower()]
    
    if not frontend_names:
        return False
    
    # Проверяем первый фронтенд процесс
    pm2_name = frontend_names[0]
    # Получаем команду запуска через pm2 describe
    describe_result = run_command(f"pm2 describe {pm2_name} 2>/dev/null | grep -E 'script args|exec cwd' | head -1", cwd=None)
    
    if describe_result["success"] and describe_result["stdout"]:
        script_args = describe_result["stdout"].lower()
        # Если в команде есть "dev", значит dev режим
        return "dev" in script_args
    
    # Альтернативный способ: через pm2 jlist
    jlist_result = run_command("pm2 jlist 2>/dev/null", cwd=None)
    if jlist_result["success"]:
        import json
        try:
            processes = json.loads(jlist_result["stdout"])
            for proc in processes:
                if proc.get("name") == pm2_name:
                    args = proc.get("pm2_env", {}).get("args", "")
                    if isinstance(args, list):
                        args = " ".join(args)
                    return "dev" in str(args).lower()
        except:
            pass
    
    return False

def npm_build(repo_key: str, clean_cache: bool = False) -> Dict[str, Any]:
    """npm run build для frontend"""
    if not _find_repo(repo_key):
        return {"success": False, "error": f"Репозиторий {repo_key} не найден"}
    
    frontend_path = os.path.join(_find_repo(repo_key)["path"], "frontend")
    if not os.path.exists(frontend_path):
        return {"success": False, "error": f"Папка frontend не найдена в {repo_key}"}
    
    # Очистка кэша если нужно
    if clean_cache:
        next_cache_path = os.path.join(frontend_path, ".next")
        if os.path.exists(next_cache_path):
            rm_result = run_command(f"rm -rf {shlex.quote(next_cache_path)}", cwd=frontend_path)
            if not rm_result["success"]:
                return {
                    "success": False,
                    "error": f"Ошибка при удалении кэша: {rm_result['stderr']}",
                    "output": rm_result["stderr"] or rm_result["stdout"]
                }
    
    build_cmd = "npm run build"
    result = run_command(build_cmd, cwd=frontend_path)
    if not result["success"]:
        # Объединяем stdout и stderr для полного вывода
        stdout = result["stdout"] or ""
        stderr = result["stderr"] or ""
        full_output = ""
        if stdout:
            full_output += stdout
        if stderr:
            if full_output:
                full_output += "\n\n--- stderr ---\n"
            full_output += stderr
        
        # Ограничиваем размер, но сохраняем последние строки
        if len(full_output) > 5000:
            lines = full_output.split("\n")
            # Берем первые 50 строк (обычно там важная информация) и последние 2000 символов
            first_part = "\n".join(lines[:50])
            last_part = full_output[-2000:]
            full_output = first_part + "\n\n... (пропущено) ...\n\n" + last_part
        
        return {
            "success": False,
            "error": stderr or stdout or "Ошибка при сборке",
            "output": full_output,
            "command": result.get("command", build_cmd),
            "cwd": result.get("cwd", frontend_path),
            "returncode": result.get("returncode", -1),
            "stdout": stdout,
            "stderr": stderr
        }
    return {
        "success": result["success"],
        "output": result["stdout"][-500:] if len(result["stdout"]) > 500 else result["stdout"],
        "details": f"npm run build в {repo_key}" + (" (с очисткой кэша)" if clean_cache else "")
    }

def pm2_restart(repo_key: str) -> Dict[str, Any]:
    """Перезапуск PM2 процессов"""
    if repo_key not in ALL_REPOS:
        return {"success": False, "error": f"Репозиторий {repo_key} не найден"}
    
    pm2_names = ALL_REPOS[repo_key].get("pm2_names", [])
    if not pm2_names:
        return {"success": False, "error": f"PM2 процессы не настроены для {repo_key}"}
    
    outputs = []
    errors = []
    all_success = True
    
    for pm2_name in pm2_names:
        restart_cmd = f"pm2 restart {pm2_name}"
        result = run_command(restart_cmd)
        if result["success"]:
            outputs.append(f"{pm2_name}: OK")
        else:
            all_success = False
            error_msg = result["stderr"] or result["stdout"] or "Ошибка перезапуска"
            outputs.append(f"{pm2_name}: FAIL - {error_msg}")
            errors.append({
                "process": pm2_name,
                "command": result.get("command", restart_cmd),
                "error": error_msg,
                "output": result["stderr"] or result["stdout"]
            })
    
    response = {
        "success": all_success,
        "output": "\n".join(outputs),
        "details": f"pm2 restart для {repo_key}"
    }
    if errors:
        response["errors"] = errors
        response["error"] = f"Ошибки при перезапуске: {', '.join([e['process'] for e in errors])}"
    
    return response

def pm2_restart_frontend(repo_key: str) -> Dict[str, Any]:
    """Перезапуск только фронтенд процессов PM2"""
    if repo_key not in ALL_REPOS:
        return {"success": False, "error": f"Репозиторий {repo_key} не найден"}
    
    pm2_names = ALL_REPOS[repo_key].get("pm2_names", [])
    if not pm2_names:
        return {"success": False, "error": f"PM2 процессы не настроены для {repo_key}"}
    
    # Фильтруем только фронтенд процессы (содержат "frontend" или "web" в имени)
    frontend_names = [name for name in pm2_names if "frontend" in name.lower() or "web" in name.lower()]
    
    if not frontend_names:
        return {"success": False, "error": f"Фронтенд процессы не найдены для {repo_key}"}
    
    outputs = []
    errors = []
    all_success = True
    
    for pm2_name in frontend_names:
        restart_cmd = f"pm2 restart {pm2_name}"
        result = run_command(restart_cmd)
        if result["success"]:
            outputs.append(f"{pm2_name}: OK")
        else:
            all_success = False
            error_msg = result["stderr"] or result["stdout"] or "Ошибка перезапуска"
            outputs.append(f"{pm2_name}: FAIL - {error_msg}")
            errors.append({
                "process": pm2_name,
                "command": result.get("command", restart_cmd),
                "error": error_msg,
                "output": result["stderr"] or result["stdout"]
            })
    
    response = {
        "success": all_success,
        "output": "\n".join(outputs),
        "details": f"pm2 restart frontend для {repo_key}"
    }
    if errors:
        response["errors"] = errors
        response["error"] = f"Ошибки при перезапуске: {', '.join([e['process'] for e in errors])}"
    
    return response

def frontend_restart_with_clean_cache(repo_key: str) -> Dict[str, Any]:
    """Перезапустить фронтенд с очисткой кэша .next (для dev и prod)"""
    if not _find_repo(repo_key):
        return {"success": False, "error": f"Репозиторий {repo_key} не найден"}
    
    frontend_path = os.path.join(_find_repo(repo_key)["path"], "frontend")
    if not os.path.exists(frontend_path):
        return {"success": False, "error": f"Папка frontend не найдена в {repo_key}"}
    
    # Проверяем режим работы
    is_dev = _is_frontend_dev_mode(repo_key)
    
    # Очищаем кэш
    next_cache_path = os.path.join(frontend_path, ".next")
    if os.path.exists(next_cache_path):
        rm_result = run_command(f"rm -rf {shlex.quote(next_cache_path)}", cwd=frontend_path)
        if not rm_result["success"]:
            return {
                "success": False,
                "error": f"Ошибка при удалении кэша: {rm_result['stderr']}",
                "output": rm_result["stderr"] or rm_result["stdout"]
            }
    
    # Для prod режима нужно пересобрать после очистки кэша
    if not is_dev:
        build_result = npm_build(repo_key, clean_cache=False)  # Кэш уже очищен
        if not build_result["success"]:
            return {
                "success": False,
                "error": f"Ошибка при пересборке после очистки кэша: {build_result.get('error', '')}",
                "output": build_result.get("output", ""),
                "build": build_result
            }
    
    # Перезапускаем фронтенд
    restart_result = pm2_restart_frontend(repo_key)
    
    return {
        "success": restart_result["success"],
        "restart": restart_result,
        "output": f"Кэш .next очищен" + (f"\n\n{build_result.get('output', '')}" if not is_dev else "") + f"\n\n{restart_result.get('output', '')}",
        "details": f"Перезапуск фронтенда {repo_key} с очисткой кэша" + (" (с пересборкой)" if not is_dev else "")
    }

def frontend_rebuild(repo_key: str, clean_cache: bool = False) -> Dict[str, Any]:
    """Пересобрать фронтенд и перезапустить (только для prod режима)"""
    if repo_key not in ALL_REPOS:
        return {"success": False, "error": f"Репозиторий {repo_key} не найден"}
    
    # Проверяем режим работы
    is_dev = _is_frontend_dev_mode(repo_key)
    if is_dev:
        # Для dev режима просто перезапускаем
        return {
            "success": False,
            "error": "Фронтенд работает в dev режиме. Используйте 'Перезапустить фронт' или 'Перезапустить с очисткой кэша'.",
            "details": "В dev режиме пересборка не требуется"
        }
    
    # Для prod режима: сборка + перезапуск
    build_result = npm_build(repo_key, clean_cache=clean_cache)
    if not build_result["success"]:
        return build_result
    
    # Перезапускаем фронтенд
    restart_result = pm2_restart_frontend(repo_key)
    
    return {
        "success": restart_result["success"],
        "build": build_result,
        "restart": restart_result,
        "output": f"{build_result.get('output', '')}\n\n{restart_result.get('output', '')}",
        "details": f"Пересборка и перезапуск фронтенда {repo_key}" + (" (с очисткой кэша)" if clean_cache else "")
    }

def pm2_restart_api(api_name: str) -> Dict[str, Any]:
    """Перезапуск отдельного API процесса"""
    # Маппинг имен для API
    api_processes = {
        "prod": "ai-chaban2-api",
        "staging": "ai-chaban2-staging-api"
    }
    
    pm2_name = api_processes.get(api_name, api_name)
    restart_cmd = f"pm2 restart {pm2_name}"
    result = run_command(restart_cmd)
    
    if not result["success"]:
        return {
            "success": False,
            "error": result["stderr"] or "Ошибка перезапуска API",
            "output": result["stdout"] or result["stderr"],
            "command": result.get("command", restart_cmd),
            "returncode": result.get("returncode", -1)
        }
    
    return {
        "success": result["success"],
        "output": f"{pm2_name}: OK",
        "details": f"pm2 restart {pm2_name}"
    }

def deploy(repo_key: str, source_branch: str = None) -> Dict[str, Any]:
    """Полный деплой: merge + build + restart"""
    steps = []
    
    # 1. Merge (если указана source_branch)
    if source_branch:
        merge_result = git_merge(repo_key, source_branch)
        steps.append({"step": "merge", "result": merge_result})
        if not merge_result["success"]:
            return {"success": False, "steps": steps, "error": "Ошибка при merge"}
    else:
        # Просто pull
        pull_result = git_pull(repo_key)
        steps.append({"step": "pull", "result": pull_result})
        if not pull_result["success"]:
            return {"success": False, "steps": steps, "error": "Ошибка при pull"}
    
    # 2. Build (только для prod и staging)
    if repo_key in ["prod", "staging"]:
        build_result = npm_build(repo_key)
        steps.append({"step": "build", "result": build_result})
        if not build_result["success"]:
            return {"success": False, "steps": steps, "error": "Ошибка при build"}
    
    # 3. Restart PM2
    restart_result = pm2_restart(repo_key)
    steps.append({"step": "restart", "result": restart_result})
    
    return {
        "success": restart_result["success"],
        "steps": steps,
        "details": f"Деплой {repo_key} завершён"
    }

def merge_preview_to_staging(repo_key: str) -> Dict[str, Any]:
    """Перенос изменений из preview ветки в staging"""
    if repo_key not in ALL_REPOS:
        return {"success": False, "error": f"Репозиторий {repo_key} не найден"}
    
    preview_repo = ALL_REPOS[repo_key]
    preview_path = preview_repo["path"]
    preview_branch = preview_repo["branch"]  # например feature/rustam
    
    # Путь к staging
    staging_path = REPOS.get("staging", {}).get("path")
    if not staging_path:
        return {"success": False, "error": "Репозиторий staging не настроен"}
    
    # 1. Сначала push изменений из preview (если есть)
    push_result = run_command(f"git push origin {preview_branch}", cwd=preview_path)
    
    # 2. Переключаемся на staging и делаем merge
    # Fetch в staging
    fetch_result = run_command("git fetch origin", cwd=staging_path)
    if not fetch_result["success"]:
        return {"success": False, "error": "Ошибка fetch в staging", "output": fetch_result["stderr"]}
    
    # Merge preview ветки в staging
    merge_result = run_command(f"git merge origin/{preview_branch} --no-edit", cwd=staging_path)
    if not merge_result["success"]:
        conflicts, ours_label, theirs_label = _get_conflicts(staging_path)
        if conflicts:
            return {
                "success": False,
                "conflict": True,
                "files": conflicts,
                "ours_label": "staging",
                "theirs_label": preview_branch,
                "error": f"Конфликты при merge {preview_branch} в staging",
                "output": merge_result["stderr"] or merge_result["stdout"]
            }
        return {
            "success": False, 
            "error": f"Ошибка merge {preview_branch} в staging",
            "output": merge_result["stderr"] or merge_result["stdout"]
        }
    
    # Push staging
    push_staging = run_command("git push origin staging", cwd=staging_path)
    
    return {
        "success": push_staging["success"],
        "output": f"Изменения из {preview_branch} перенесены в staging\n{merge_result['stdout']}",
        "details": f"{preview_branch} → staging"
    }

def merge_staging_to_preview(repo_key: str) -> Dict[str, Any]:
    """Синхронизация preview с staging - подтянуть изменения из staging в preview"""
    if repo_key not in ALL_REPOS:
        return {"success": False, "error": f"Репозиторий {repo_key} не найден"}
    
    # Проверяем, что это preview репозиторий
    if repo_key in ["prod", "staging"]:
        return {"success": False, "error": f"Синхронизация со staging доступна только для preview окружений"}
    
    preview_repo = ALL_REPOS[repo_key]
    preview_path = preview_repo["path"]
    preview_branch = preview_repo["branch"]
    
    # 1. Fetch последние изменения
    fetch_result = run_command("git fetch origin", cwd=preview_path)
    if not fetch_result["success"]:
        return {"success": False, "error": "Ошибка fetch", "output": fetch_result["stderr"]}
    
    # 2. Merge staging в текущую ветку preview
    merge_result = run_command("git merge origin/staging --no-edit", cwd=preview_path)
    if not merge_result["success"]:
        conflicts, ours_label, theirs_label = _get_conflicts(preview_path)
        if conflicts:
            return {
                "success": False,
                "conflict": True,
                "files": conflicts,
                "ours_label": preview_branch,
                "theirs_label": "staging",
                "error": f"Конфликты при merge staging в {preview_branch}",
                "output": merge_result["stderr"] or merge_result["stdout"]
            }
        return {
            "success": False, 
            "error": f"Ошибка merge staging в {preview_branch}",
            "output": merge_result["stderr"] or merge_result["stdout"]
        }
    
    # 3. Push изменений в preview ветку
    push_result = run_command(f"git push origin {preview_branch}", cwd=preview_path)
    
    return {
        "success": push_result["success"],
        "output": f"Изменения из staging перенесены в {preview_branch}\n{merge_result['stdout']}",
        "details": f"staging → {preview_branch}"
    }


def get_diff(repo_key: str, source_branch: str) -> Dict[str, Any]:
    """Получить diff между текущей веткой и source_branch"""
    try:
        source_branch = validate_branch_name(source_branch)
    except ValueError as e:
        return {"success": False, "error": str(e)}
    if repo_key not in ALL_REPOS:
        return {"success": False, "error": f"Репозиторий {repo_key} не найден"}
    
    path = ALL_REPOS[repo_key]["path"]
    
    # Fetch
    run_command("git fetch origin", cwd=path)
    
    # Diff stat
    result = run_command(f"git diff --stat HEAD..origin/{source_branch}", cwd=path)
    
    # Количество коммитов
    commits_result = run_command(f"git log --oneline HEAD..origin/{source_branch}", cwd=path)
    commits = commits_result["stdout"].split("\n") if commits_result["stdout"] else []
    
    return {
        "success": True,
        "diff_stat": result["stdout"] if result["success"] else "",
        "commits": [c for c in commits if c.strip()],
        "commits_count": len([c for c in commits if c.strip()])
    }

def get_commits(repo_key: str, limit: int = 20) -> Dict[str, Any]:
    """Получить список последних коммитов"""
    limit = clamp_int(limit, default=20, min_value=1, max_value=100)
    if repo_key not in ALL_REPOS:
        return {"success": False, "error": f"Репозиторий {repo_key} не найден"}
    
    path = ALL_REPOS[repo_key]["path"]
    
    # Получаем список коммитов с хешем, датой и сообщением
    result = run_command(
        f'git log --oneline --format="%h|%ad|%s" --date=format:"%d.%m %H:%M" -n {limit}',
        cwd=path
    )
    
    if not result["success"]:
        return {"success": False, "error": result["stderr"]}
    
    commits = []
    for line in result["stdout"].split("\n"):
        if line.strip():
            parts = line.split("|", 2)
            if len(parts) >= 3:
                commits.append({
                    "hash": parts[0].strip(),
                    "date": parts[1].strip(),
                    "message": parts[2].strip()[:80]  # Ограничиваем длину сообщения
                })
    
    return {
        "success": True,
        "commits": commits
    }

def get_commit_diff(repo_key: str, commit_hash: str) -> Dict[str, Any]:
    """Получить изменения между текущим коммитом и указанным"""
    try:
        commit_hash = validate_commit_hash(commit_hash)
    except ValueError as e:
        return {"success": False, "error": str(e)}
    if repo_key not in ALL_REPOS:
        return {"success": False, "error": f"Репозиторий {repo_key} не найден"}
    
    path = ALL_REPOS[repo_key]["path"]
    
    # Получаем текущий коммит
    current = run_command("git rev-parse --short HEAD", cwd=path)
    current_hash = current["stdout"].strip() if current["success"] else "HEAD"
    
    # Получаем статистику изменений
    stat_result = run_command(f"git diff --stat {commit_hash}..HEAD", cwd=path)
    
    # Получаем список измененных файлов с типом изменения
    files_result = run_command(f"git diff --name-status {commit_hash}..HEAD", cwd=path)
    
    files = []
    if files_result["success"] and files_result["stdout"]:
        for line in files_result["stdout"].split("\n"):
            if line.strip():
                parts = line.split("\t", 1)
                if len(parts) == 2:
                    status = parts[0].strip()
                    filename = parts[1].strip()
                    status_label = {
                        "A": "Добавлен",
                        "M": "Изменен", 
                        "D": "Удален",
                        "R": "Переименован"
                    }.get(status[0], status)
                    files.append({
                        "status": status,
                        "status_label": status_label,
                        "file": filename
                    })
    
    # Количество коммитов между
    commits_result = run_command(f"git log --oneline {commit_hash}..HEAD", cwd=path)
    commits_between = len([c for c in commits_result["stdout"].split("\n") if c.strip()]) if commits_result["success"] else 0
    
    return {
        "success": True,
        "current_commit": current_hash,
        "target_commit": commit_hash,
        "commits_between": commits_between,
        "files_changed": len(files),
        "files": files[:50],  # Ограничиваем до 50 файлов
        "stat": stat_result["stdout"][-1000:] if stat_result["success"] else ""
    }

def git_reset_to_commit(repo_key: str, commit_hash: str) -> Dict[str, Any]:
    """Откатиться к указанному коммиту"""
    try:
        commit_hash = validate_commit_hash(commit_hash)
    except ValueError as e:
        return {"success": False, "error": str(e)}
    if repo_key not in ALL_REPOS:
        return {"success": False, "error": f"Репозиторий {repo_key} не найден"}
    
    path = ALL_REPOS[repo_key]["path"]
    
    # Проверяем что коммит существует
    check_cmd = f"git cat-file -t {commit_hash}"
    check = run_command(check_cmd, cwd=path)
    if not check["success"]:
        return {
            "success": False, 
            "error": check["stderr"] or f"Коммит {commit_hash} не найден",
            "command": check.get("command", check_cmd),
            "cwd": check.get("cwd", path)
        }
    
    # Сохраняем текущий коммит на случай если нужно будет вернуться
    current_cmd = "git rev-parse --short HEAD"
    current = run_command(current_cmd, cwd=path)
    current_hash = current["stdout"].strip() if current["success"] else "unknown"
    
    # Делаем hard reset к коммиту
    reset_cmd = f"git reset --hard {commit_hash}"
    result = run_command(reset_cmd, cwd=path)
    
    if not result["success"]:
        return {
            "success": False,
            "error": result["stderr"] or "Ошибка отката",
            "output": result["stdout"] or result["stderr"],
            "command": result.get("command", reset_cmd),
            "cwd": result.get("cwd", path),
            "returncode": result.get("returncode", -1)
        }
    
    return {
        "success": True,
        "output": f"Откат с {current_hash} на {commit_hash} выполнен успешно",
        "previous_commit": current_hash,
        "current_commit": commit_hash
    }


def discard_all_changes(repo_key: str, include_untracked: bool = False) -> Dict[str, Any]:
    """Отменить ВСЕ незакоммиченные изменения"""
    if repo_key not in ALL_REPOS:
        return {"success": False, "error": f"Репозиторий {repo_key} не найден"}
    
    path = ALL_REPOS[repo_key]["path"]
    
    # Сначала сбрасываем staged изменения
    reset_cmd = "git reset HEAD"
    run_command(reset_cmd, cwd=path)
    
    # Отменяем все изменения в отслеживаемых файлах
    checkout_cmd = "git checkout -- ."
    result = run_command(checkout_cmd, cwd=path)
    
    if not result["success"]:
        return {
            "success": False,
            "error": result["stderr"] or "Ошибка при отмене изменений",
            "output": result["stdout"] or result["stderr"],
            "command": result.get("command", checkout_cmd),
            "cwd": result.get("cwd", path)
        }
    
    output_parts = ["Изменения в отслеживаемых файлах отменены"]
    
    # Если нужно удалить неотслеживаемые файлы
    if include_untracked:
        clean_cmd = "git clean -fd"
        clean_result = run_command(clean_cmd, cwd=path)
        if clean_result["success"]:
            output_parts.append("Неотслеживаемые файлы удалены")
            if clean_result["stdout"]:
                output_parts.append(clean_result["stdout"])
        else:
            output_parts.append(f"Ошибка при удалении неотслеживаемых файлов: {clean_result['stderr']}")
    
    return {
        "success": True,
        "output": "\n".join(output_parts)
    }


def discard_file_changes(repo_key: str, file_path: str) -> Dict[str, Any]:
    """Отменить изменения в конкретном файле"""
    if repo_key not in ALL_REPOS:
        return {"success": False, "error": f"Репозиторий {repo_key} не найден"}
    
    path = ALL_REPOS[repo_key]["path"]
    
    # Экранируем путь к файлу
    safe_file = shlex.quote(file_path)
    
    # Проверяем, является ли файл новым (untracked)
    status_cmd = f"git status --porcelain -- {safe_file}"
    status = run_command(status_cmd, cwd=path)
    
    if status["success"] and status["stdout"]:
        status_line = status["stdout"].strip()
        if status_line.startswith("??"):
            # Файл неотслеживаемый - удаляем его
            full_path = os.path.join(path, file_path)
            try:
                if os.path.isfile(full_path):
                    os.remove(full_path)
                elif os.path.isdir(full_path):
                    import shutil
                    shutil.rmtree(full_path)
                return {
                    "success": True,
                    "output": f"Неотслеживаемый файл {file_path} удалён"
                }
            except Exception as e:
                return {
                    "success": False,
                    "error": f"Ошибка удаления файла: {str(e)}"
                }
    
    # Если файл отслеживаемый - сбрасываем изменения
    # Сначала убираем из staged
    unstage_cmd = f"git reset HEAD -- {safe_file}"
    run_command(unstage_cmd, cwd=path)
    
    # Затем отменяем изменения
    checkout_cmd = f"git checkout -- {safe_file}"
    result = run_command(checkout_cmd, cwd=path)
    
    if not result["success"]:
        return {
            "success": False,
            "error": result["stderr"] or f"Ошибка при отмене изменений в {file_path}",
            "output": result["stdout"] or result["stderr"],
            "command": result.get("command", checkout_cmd),
            "cwd": result.get("cwd", path)
        }
    
    return {
        "success": True,
        "output": f"Изменения в файле {file_path} отменены"
    }


def resolve_merge_conflicts(repo_key: str, decisions: List[Dict[str, str]]) -> Dict[str, Any]:
    """Разрешить конфликты, выбирая сторону ours/theirs для файлов."""
    if repo_key not in ALL_REPOS:
        return {"success": False, "error": f"Репозиторий {repo_key} не найден"}

    path = ALL_REPOS[repo_key]["path"]

    # Проверяем, есть ли активный merge
    merge_head = run_command("test -f .git/MERGE_HEAD && echo 'yes' || echo 'no'", cwd=path)
    if not merge_head["success"] or merge_head["stdout"].strip() != "yes":
        return {"success": False, "error": "Нет активного merge для разрешения"}

    # Получаем текущие конфликты
    current_conflicts, ours_label, theirs_label = _get_conflicts(path)
    
    # Если есть конфликты, разрешаем их
    if current_conflicts:
        # Решения в словарь
        decisions_map = {d["file"]: d.get("side", "theirs") for d in decisions if d.get("file")}

        for c in current_conflicts:
            file_path = c["file"]
            side = decisions_map.get(file_path, "theirs")
            # Поддерживаем только ours/theirs
            if side == "ours":
                run_command(f"git checkout --ours {shlex.quote(file_path)}", cwd=path)
            else:
                run_command(f"git checkout --theirs {shlex.quote(file_path)}", cwd=path)
            run_command(f"git add {shlex.quote(file_path)}", cwd=path)

        # Проверяем оставшиеся конфликты
        left_conflicts, _, _ = _get_conflicts(path)
        if left_conflicts:
            return {
                "success": True,
                "conflict": True,
                "files": left_conflicts,
                "ours_label": ours_label,
                "theirs_label": theirs_label,
                "message": "Часть конфликтов остаётся, выберите для остальных"
            }
    elif decisions:
        # Если конфликтов нет, но есть решения - возможно они уже были разрешены
        # Просто добавляем файлы из решений на всякий случай
        for d in decisions:
            file_path = d.get("file")
            if file_path:
                run_command(f"git add {shlex.quote(file_path)}", cwd=path)

    # Проверяем, есть ли еще unmerged файлы
    unmerged_check = run_command("git diff --name-only --diff-filter=U", cwd=path)
    if unmerged_check["success"] and unmerged_check["stdout"].strip():
        remaining = unmerged_check["stdout"].strip().split("\n")
        return {
            "success": False,
            "error": f"Остались неразрешенные конфликты: {', '.join(remaining)}",
            "conflict": True,
            "files": [{"file": f} for f in remaining if f.strip()]
        }

    # Завершаем merge
    commit_result = run_command("git commit --no-edit", cwd=path)
    if not commit_result["success"]:
        # Проверяем, может merge уже завершен
        merge_head_after = run_command("test -f .git/MERGE_HEAD && echo 'yes' || echo 'no'", cwd=path)
        if merge_head_after["success"] and merge_head_after["stdout"].strip() != "yes":
            # Merge завершен, но commit не прошел - возможно нет изменений для коммита
            return {
                "success": True,
                "merged": True,
                "message": "Merge завершён (возможно, был fast-forward или уже закоммичен)"
            }
        return {
            "success": False,
            "error": commit_result["stderr"] or commit_result["stdout"] or "Не удалось завершить merge",
        }

    return {
        "success": True,
        "merged": True,
        "message": "Конфликты решены, merge завершён",
        "output": commit_result["stdout"]
    }


def merge_abort(repo_key: str) -> Dict[str, Any]:
    """Отменить незавершённый merge (git merge --abort)."""
    if repo_key not in ALL_REPOS:
        return {"success": False, "error": f"Репозиторий {repo_key} не найден"}

    path = ALL_REPOS[repo_key]["path"]

    # Проверим, есть ли активный merge через проверку файла MERGE_HEAD
    merge_head = run_command("test -f .git/MERGE_HEAD && echo 'yes' || echo 'no'", cwd=path)
    if not merge_head["success"] or merge_head["stdout"].strip() != "yes":
        return {"success": False, "error": "Нет активного merge для отмены"}

    result = run_command("git merge --abort", cwd=path)
    if not result["success"]:
        return {"success": False, "error": result["stderr"] or result["stdout"] or "Не удалось выполнить merge --abort"}

    return {"success": True, "message": "Merge отменён"}

def get_pm2_logs(pm2_name: str, lines: int = 100) -> Dict[str, Any]:
    """Получить логи PM2 процесса"""
    lines = clamp_int(lines, default=100, min_value=10, max_value=500)
    if not isinstance(pm2_name, str) or not re.fullmatch(r"^[A-Za-z0-9._\-]+$", pm2_name):
        return {"success": False, "error": "Некорректное имя PM2 процесса", "logs": []}
    # Проверяем что процесс существует
    check_cmd = f"pm2 describe {pm2_name} 2>/dev/null | head -1"
    check = run_command(check_cmd)
    if not check["success"] or "not found" in check["stderr"].lower():
        return {
            "success": False,
            "error": f"PM2 процесс {pm2_name} не найден",
            "logs": []
        }
    
    # Получаем логи (последние N строк)
    log_cmd = f"pm2 logs {pm2_name} --lines {lines} --nostream --raw 2>&1"
    result = run_command(log_cmd)
    
    if not result["success"]:
        return {
            "success": False,
            "error": result["stderr"] or "Ошибка при получении логов",
            "logs": []
        }
    
    # Парсим логи
    logs = []
    output = result["stdout"] or result["stderr"] or ""
    
    # PM2 логи в формате --raw могут быть в разных форматах
    # Формат 1: "timestamp | process_name | log_level | message"
    # Формат 2: "process_name | log_level | message"
    # Формат 3: просто текст без разделителей
    for line in output.split("\n"):
        if not line.strip():
            continue
        
        # Пытаемся распарсить формат с разделителями |
        parts = [p.strip() for p in line.split("|")]
        
        timestamp = ""
        process = pm2_name
        log_level = "info"
        message = line.strip()
        
        if len(parts) >= 4:
            # Формат: timestamp | process_name | log_level | message
            timestamp = parts[0]
            process = parts[1]
            log_level_raw = parts[2].lower()
            message = " | ".join(parts[3:])  # Объединяем оставшиеся части
        elif len(parts) >= 3:
            # Формат: process_name | log_level | message
            process = parts[0]
            log_level_raw = parts[1].lower()
            message = " | ".join(parts[2:])
        elif len(parts) >= 2:
            # Формат: process_name | message
            process = parts[0]
            message = " | ".join(parts[1:])
        else:
            # Просто текст
            log_level_raw = ""
        
        # Определяем тип лога по содержимому
        log_type = "info"
        line_lower = line.lower()
        message_lower = message.lower()
        
        # Проверяем наличие ключевых слов для определения уровня
        if ("error" in line_lower or "err" in line_lower or "exception" in line_lower or 
            "failed" in line_lower or "failure" in message_lower):
            log_type = "error"
        elif ("warn" in line_lower or "warning" in line_lower):
            log_type = "warn"
        elif ("debug" in line_lower or "trace" in line_lower):
            log_type = "debug"
        elif log_level_raw:
            # Если есть явный уровень в логе
            if "error" in log_level_raw or "err" in log_level_raw:
                log_type = "error"
            elif "warn" in log_level_raw:
                log_type = "warn"
            elif "debug" in log_level_raw:
                log_type = "debug"
        
        # Очищаем сообщение от лишних пробелов и переносов
        message_clean = message.strip()
        
        # Если сообщение выглядит как JSON, пытаемся его валидировать и минифицировать для передачи
        # (на фронтенде будем форматировать)
        try:
            import json
            json.loads(message_clean)
            # Это валидный JSON - оставляем как есть, фронтенд отформатирует
        except:
            pass
        
        logs.append({
            "timestamp": timestamp,
            "process": process,
            "level": log_type,
            "message": message_clean,
            "raw": line
        })
    
    return {
        "success": True,
        "pm2_name": pm2_name,
        "lines": len(logs),
        "logs": logs,
        "raw_output": output[-5000:] if len(output) > 5000 else output  # Ограничиваем размер
    } 

