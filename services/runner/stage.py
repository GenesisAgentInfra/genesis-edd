"""Stage only the controller, VM scripts and native provider definitions."""
import shutil
import sys
from pathlib import Path

root = Path(__file__).resolve().parent


def stage(dest):
    dest.mkdir(parents=True, exist_ok=False)
    for file in ('Dockerfile','issue.py','server.py','twins.py','session.py','native_stripe.py','native_supabase.py','native_unstructured.py','native_documenso.py','reserve.py'):
        shutil.copy2(root/file,dest/file)
    shutil.copy2(root.parents[1]/'src/harbor/desktop_recorder.py',dest/'desktop_recorder.py')
    for file in ('browser_desktop.py','browser_provider.py','browser_vault.py','browser_session.py','browser_access.py',
                 'browser_window.py','browser-requirements.txt','observed_trial.py','observed_inputs.py','observed_driver.py','journey_audit.py'):
        shutil.copy2(root/file,dest/file)
    (dest/'vm').mkdir()
    for file in ('edd_hosted.py','vm.py','transport.py','native_db.py','native_document.py','native_documenso.py'):
        shutil.copy2(root/'vm'/file,dest/'vm'/file)
    (dest/'vm/parser').mkdir()
    for file in ('worker.py','requirements.lock','Dockerfile'):
        shutil.copy2(root/'vm/parser'/file,dest/'vm/parser'/file)
    (dest/'vm/documenso').mkdir()
    for file in ('api.cjs','seed.cjs'):
        shutil.copy2(root/'vm/documenso'/file,dest/'vm/documenso'/file)
    (dest/'native').mkdir()
    for name in ('stripe','supabase','unstructured','documenso'):
        shutil.copy2(root.parents[1]/'skills/write-eval/assets/standins'/(name+'.json'),dest/'native')


if __name__ == '__main__':
    stage(Path(sys.argv[1]))
