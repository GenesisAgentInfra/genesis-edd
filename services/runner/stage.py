"""Stage only the controller, VM scripts and native provider definitions."""
import shutil
import sys
from pathlib import Path

root = Path(__file__).resolve().parent


def stage(dest):
    dest.mkdir(parents=True, exist_ok=False)
    for file in ('Dockerfile','issue.py','server.py','twins.py','session.py','native_stripe.py','native_supabase.py','reserve.py'):
        shutil.copy2(root/file,dest/file)
    (dest/'vm').mkdir()
    for file in ('edd_hosted.py','vm.py','transport.py','native_db.py'):
        shutil.copy2(root/'vm'/file,dest/'vm'/file)
    (dest/'native').mkdir()
    for name in ('stripe','supabase'):
        shutil.copy2(root.parents[1]/'skills/write-eval/assets/standins'/(name+'.json'),dest/'native')


if __name__ == '__main__':
    stage(Path(sys.argv[1]))
