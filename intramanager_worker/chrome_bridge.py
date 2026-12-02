"""Bounded native Chrome transport. Only local app requests carry sale data; Chrome returns receipts."""
import base64
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import struct
import sys
import time
import uuid
from contextlib import contextmanager
from urllib.parse import urlparse, parse_qs

HOST = 'dk.provitracker.masterark'
WORKBOOK_ACTIONS = {'probe', 'setup', 'install', 'register'}
NATIVE_ACTIONS = WORKBOOK_ACTIONS | {'outlook'}
VERSIONED_ACTIONS = {'install', 'register', 'outlook'}
RETIRED_EXTENSION_FILES = ('intramanager.js',)
LIMIT = 16384
MAIL_LIMIT = 524288
EXTENSION_FILES = ('manifest.json', 'background.js', 'diagnostics.js', 'identity.js', 'probe.js', 'popup.html', 'popup.js', 'office_ui.js', 'office_setup.js', 'receipt.js', 'outlook.js', 'excel_online_sales_registration_v3.ts', 'excel_online_sales_registration_v4.ts')

def version_tuple(value):
    parts = str(value).split('.')
    if not 1 <= len(parts) <= 4 or any(not p.isdigit() or int(p) > 65535 for p in parts):
        raise ValueError('Ugyldigt versionsnummer i Chrome-udvidelsen.')
    return tuple(int(p) for p in parts) + (0,) * (4 - len(parts))

def package_hash(contents):
    digest = hashlib.sha256()
    for name in sorted(contents):
        digest.update(name.encode('utf-8') + b'\0' + contents[name] + b'\0')
    return digest.hexdigest()

@contextmanager
def update_lock():
    folder = root()
    folder.mkdir(parents=True, exist_ok=True)
    with (folder / 'update.lock').open('a+b') as lock:
        if lock.tell() == 0:
            lock.write(b'0')
            lock.flush()
        lock.seek(0)
        try:
            if sys.platform == 'win32':
                import msvcrt
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise RuntimeError('Chrome-udvidelsen opdateres allerede. Prøv igen om lidt.') from exc
        try:
            yield
        finally:
            lock.seek(0)
            if sys.platform == 'win32':
                msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(lock.fileno(), fcntl.LOCK_UN)

def ready_package():
    folder = root()
    ready = read_json(folder / 'installed.json')
    try:
        names = ready.get('files', [])
        if not valid_package_files(names):
            return {}
        contents = {name: (folder / 'extension' / name).read_bytes() for name in names}
        manifest = json.loads(contents['manifest.json'])
        if ready.get('version') == manifest['version'] and ready.get('hash') == package_hash(contents):
            return ready
    except (OSError, ValueError, KeyError):
        pass
    return {}

def valid_package_files(names):
    return isinstance(names, list) and all(
        isinstance(name, str) and name and '\\' not in name and ':' not in name
        and not PurePosixPath(name).is_absolute() and '..' not in PurePosixPath(name).parts
        for name in names) and set(EXTENSION_FILES).issubset(names)

def extension_dir():
    return Path(sys._MEIPASS) / 'chrome_extension' if getattr(sys, 'frozen', False) else Path(__file__).resolve().parent.parent / 'chrome_extension'

def extension_id():
    manifest = json.loads((extension_dir() / 'manifest.json').read_text(encoding='utf-8'))
    digest = hashlib.sha256(base64.b64decode(manifest['key'])).hexdigest()[:32]
    return ''.join(chr(ord('a') + int(c, 16)) for c in digest)

def root():
    return Path(os.environ['LOCALAPPDATA']) / 'ProviTrackerChromeBridge'

def read_frame(stream):
    header = stream.read(4)
    if not header: return None
    if len(header) != 4: raise ValueError('Truncated header')
    length, = struct.unpack('<I', header)
    if not 0 < length <= MAIL_LIMIT: raise ValueError('Invalid frame size')
    raw = stream.read(length)
    if len(raw) != length: raise ValueError('Truncated message')
    value = json.loads(raw)
    if not isinstance(value, dict): raise ValueError('Expected object')
    if length>LIMIT and not (value.get('type')=='outlook' or value.get('type')=='result' and isinstance(value.get('mail'),dict)):raise ValueError('Invalid frame size')
    return value

def write_frame(stream, value):
    raw = json.dumps(value, ensure_ascii=False).encode('utf-8')
    limit=MAIL_LIMIT if value.get('type')=='outlook' or value.get('type')=='result' and isinstance(value.get('mail'),dict) else LIMIT
    if len(raw) > limit: raise ValueError('Message too large')
    stream.write(struct.pack('<I', len(raw)) + raw)
    stream.flush()

def atomic_json(path, value):
    temp = path.with_suffix('.' + uuid.uuid4().hex + '.tmp')
    try:
        temp.write_text(json.dumps(value, ensure_ascii=False), encoding='utf-8')
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)

def read_json(path, limit=LIMIT):
    try:
        with path.open('rb') as stream:
            raw = stream.read(limit + 1)
        if len(raw) > limit: return {}
        value = json.loads(raw.decode('utf-8'))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError): return {}

def valid_workbook(url):
    try:
        parsed = urlparse(url)
        params = {k.lower(): v for k, v in parse_qs(parsed.query).items()}
        uuid.UUID(params['sourcedoc'][0].strip('{}'))
        return parsed.scheme == 'https' and parsed.hostname == '5rmarketing-my.sharepoint.com' and not parsed.username and not parsed.password
    except (ValueError, KeyError, TypeError): return False

def register_host():
    if sys.platform != 'win32' or not getattr(sys, 'frozen', False):
        raise RuntimeError('Chrome-forbindelsen skal afprøves fra den installerede Windows-version.')
    import winreg
    folder = root()
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / 'host.json'
    atomic_json(path, {'name': HOST, 'description': 'Provi Tracker masterark', 'path': sys.executable,
        'type': 'stdio', 'allowed_origins': ['chrome-extension://' + extension_id() + '/']})
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, 'Software\\Google\\Chrome\\NativeMessagingHosts\\' + HOST) as key:
        winreg.SetValueEx(key, '', 0, winreg.REG_SZ, str(path))

def install_extension(only_existing=False):
    # A stable user-owned directory keeps Chrome's unpacked installation valid
    # after application upgrades. Never load from PyInstaller's internal directory.
    destination = root() / 'extension'
    if only_existing and not (destination / 'manifest.json').exists():
        return {'success': True, 'status': 'chrome-not-installed', 'updated': False}
    with update_lock():
        request = read_json(root() / 'request.json', MAIL_LIMIT)
        if request.get('expiresAt', 0) > time.time():
            return {'success': True, 'status': 'chrome-update-deferred', 'updated': False}
        source = extension_dir()
        contents = {path.relative_to(source).as_posix(): path.read_bytes()
                    for path in source.rglob('*')
                    if path.is_file() and path.relative_to(source).as_posix() not in RETIRED_EXTENSION_FILES}
        if not valid_package_files(list(contents)):
            raise ValueError('Chrome-udvidelsens pakke er ufuldstændig.')
        manifest = json.loads(contents['manifest.json'])
        version_tuple(manifest['version'])
        current = read_json(destination / 'manifest.json')
        # An older running helper must never roll back a newer installed extension.
        if current.get('version') and version_tuple(current['version']) > version_tuple(manifest['version']):
            return {'success': True, 'status': 'chrome-prepared', 'updated': False,
                'extensionPath': str(destination), 'extensionVersion': current['version']}
        register_host()
        destination.mkdir(parents=True, exist_ok=True)
        changed = any(not (destination / name).exists() or (destination / name).read_bytes() != data
                      for name, data in contents.items())
        if changed:
            # Publish the manifest and readiness marker last. A partial copy cannot trigger reload.
            for name in sorted(n for n in contents if n != 'manifest.json') + ['manifest.json']:
                target = destination / name
                target.parent.mkdir(parents=True, exist_ok=True)
                temp = target.with_name(target.name + '.' + uuid.uuid4().hex + '.tmp')
                try:
                    temp.write_bytes(contents[name])
                    temp.replace(target)
                finally:
                    temp.unlink(missing_ok=True)
        for name in RETIRED_EXTENSION_FILES:
            (destination / name).unlink(missing_ok=True)
        atomic_json(root() / 'installed.json', {'version': manifest['version'], 'hash': package_hash(contents),
            'files': sorted(contents)})
        return {'success': True, 'status': 'chrome-prepared', 'updated': changed,
            'extensionPath': str(destination), 'extensionVersion': manifest['version']}

def sync_installed_extension():
    return install_extension(only_existing=True)

def valid_receipt(value, registration):
    if not isinstance(value, dict) or value.get('success') is not True or value.get('scriptVersion') != 4 or value.get('requestId') != registration.get('requestId'):
        return False
    if not isinstance(value.get('worksheetName'), str) or not value['worksheetName'].strip() or not isinstance(value.get('worksheetId'), str) or not value['worksheetId']:
        return False
    if registration.get('worksheetName') and value['worksheetName'] != registration['worksheetName']:
        return False
    if registration.get('isTest') is True:
        return value.get('status') == 'checked' and value.get('orderNumber') == '' and value.get('registrationId') == '' and type(value.get('row')) is int and value.get('row') == 0
    return (value.get('status') in {'registered', 'already_registered'} and type(value.get('row')) is int and 4 <= value['row'] <= 1048576
        and value.get('orderNumber') == registration.get('orderNumber') and value.get('registrationId') == registration.get('registrationId'))

def probe(payload):
    return request_chrome(payload, 'probe')

def run_registration(payload):
    return request_chrome(payload, 'install' if payload.get('action') == 'chrome-autosetup' else 'setup' if payload.get('action') == 'chrome-setup' else 'register')

def valid_email(value):
    import re
    return isinstance(value,str) and len(value)<=254 and bool(re.fullmatch(r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}",value))

def valid_mail_table(html):
    from html.parser import HTMLParser
    import re
    if not isinstance(html,str) or len(html)>120000: return False
    class Table(HTMLParser):
        def __init__(self):
            super().__init__(convert_charrefs=True);self.ok=True;self.stack=[];self.rows=[];self.tables=0
        def handle_starttag(self,tag,attrs):
            if tag not in {'table','tbody','thead','tr','td','th','br'}: self.ok=False;return
            if tag=='table':self.tables+=1
            if tag=='tr':self.rows.append(0)
            if tag in {'td','th'}:
                if not self.stack or self.stack[-1]!='tr' or not self.rows:self.ok=False;return
                self.rows[-1]+=1
            for key,value in attrs:
                if key=='style':
                    for declaration in (value or '').split(';'):
                        if not declaration.strip():continue
                        name,sep,val=declaration.partition(':')
                        if not sep or name.strip().lower() not in {'width','height','white-space','padding','text-align','vertical-align','background-color','color','font-family','font-size','font-weight','border-top','border-right','border-bottom','border-left','border-collapse','border-spacing'} or not re.fullmatch(r'[A-Za-z0-9#.,% _-]{1,100}',val.strip()):self.ok=False
                elif key in {'colspan','rowspan'}:
                    if not value or not value.isdigit() or not 1<=int(value)<=64:self.ok=False
                else:self.ok=False
            if tag!='br':self.stack.append(tag)
        def handle_endtag(self,tag):
            if not self.stack or self.stack.pop()!=tag:self.ok=False
        def handle_data(self,data):
            if data.strip() and not any(tag in {'td','th'} for tag in self.stack):self.ok=False
        def handle_comment(self,data):self.ok=False
    parser=Table()
    try:parser.feed(html);parser.close()
    except Exception:return False
    return parser.ok and not parser.stack and parser.tables==1 and len(parser.rows)==3 and 6<=parser.rows[0]<=64 and len(set(parser.rows))==1

def mail_content_hash(mail,sender):
    text='\n'.join([mail['recipient'].lower(),sender.lower(),mail['registrationId'],mail['html'],mail['text']])
    return hashlib.sha256(text.encode('utf-8')).hexdigest()

def valid_outlook_request(query):
    try:
        uuid.UUID(query['requestId'])
        if query.get('operation')=='connect':return True
        if query.get('operation')!='send' or not valid_email(query.get('expectedSender')):return False
        mail=query['mail'];uuid.UUID(mail['registrationId'])
        return valid_email(mail.get('recipient')) and mail.get('subject')=='salgs reg' and valid_mail_table(mail.get('html')) and isinstance(mail.get('text'),str) and len(mail['text'])<=40000
    except (KeyError,TypeError,ValueError):return False

def valid_outlook_result(value,query):
    if value.get('success') is not True or value.get('requestId')!=query.get('requestId') or not valid_email(value.get('senderEmail')):return False
    if query.get('operation')=='connect':return value.get('status')=='outlook-connected'
    mail=query['mail']
    return value.get('status') in {'mail-sent','mail-already-sent'} and value.get('registrationId')==mail['registrationId'] and str(value.get('recipient','')).lower()==mail['recipient'].lower() and value['senderEmail'].lower()==query['expectedSender'].lower() and value.get('contentHash')==mail_content_hash(mail,query['expectedSender'])

def valid_mail_snapshot(value,receipt,registration):
    return isinstance(value,dict) and value.get('registrationId')==registration.get('registrationId') and value.get('row')==receipt.get('row') and value.get('worksheetId')==receipt.get('worksheetId') and valid_mail_table(value.get('html')) and isinstance(value.get('text'),str) and len(value['text'])<=40000

def request_outlook(payload):
    return request_chrome(payload,'outlook')

def extension_version_loaded(required, seconds=12, since=None):
    deadline=time.monotonic()+seconds
    while time.monotonic()<deadline:
        try:
            loaded = read_json(root()/'loaded.json')
            checked_at = loaded.get('checkedAt')
            if version_tuple(loaded.get('version','0')) >= version_tuple(required) and (
                since is None or (isinstance(checked_at, (float, int)) and checked_at >= since)
            ):
                return True
        except ValueError: pass
        time.sleep(.2)
    return False

def request_chrome(payload, kind):
    started_at = time.time()
    url = payload.get('workbookUrl', '')
    if kind != 'outlook' and (kind not in WORKBOOK_ACTIONS or not valid_workbook(url)): raise ValueError('Gem et direkte link til masterarket med sourcedoc i adressen.')
    register_host()
    extension = sync_installed_extension() if kind in VERSIONED_ACTIONS else {}
    folder = root()
    request_id = str(uuid.uuid4())
    if kind in {'setup','install'} and payload.get('registration', {}).get('requestId'):
        request_id = str(uuid.UUID(payload['registration']['requestId']))
    registration = {'isTest': True, 'requestId': request_id} if kind in {'setup','install'} else dict(payload.get('registration', {}))
    if kind == 'register':
        try:
            uuid.UUID(registration['registrationId'])
            uuid.UUID(registration['requestId'])
        except (ValueError, KeyError, TypeError) as exc:
            raise ValueError('Registreringen mangler et gyldigt kontrolnummer. Ældre salg skal kontrolleres manuelt.') from exc
        request_id = registration['requestId']
        if registration.get('isTest') is True or not isinstance(registration.get('orderNumber'), str) or not registration['orderNumber'].strip():
            raise ValueError('Ugyldig salgsregistrering.')
    if kind=='outlook' and payload.get('requestId'):request_id=str(uuid.UUID(payload['requestId']))
    duration = (660 if payload.get('operation')=='connect' else 150) if kind=='outlook' else 420 if kind=='register' else 660 if kind=='install' else 35 if kind == 'probe' else 180
    envelope = {'type': kind, 'requestId': request_id, 'workbookUrl': url, 'expiresAt': time.time()+duration}
    if kind in VERSIONED_ACTIONS: envelope['requiredExtensionVersion']=json.loads((extension_dir()/'manifest.json').read_text(encoding='utf-8'))['version']
    if kind not in {'probe','outlook'}: envelope['registration'] = registration
    if kind=='outlook':
        envelope.update({key:payload.get(key) for key in ['operation','expectedSender','mail','reviewedRetry']})
        if not valid_outlook_request(envelope):raise ValueError('Kontrollér Outlook-afsender, modtager og mailudsnit.')
    if len(json.dumps(envelope, ensure_ascii=False).encode('utf-8')) > (MAIL_LIMIT if kind=='outlook' else LIMIT):
        raise ValueError('Salgsregistreringen er for lang til Chrome. Forkort bemærkningerne og prøv igen.')
    connecting_outlook = kind == 'outlook' and envelope['operation'] == 'connect'
    if connecting_outlook and extension.get('status') == 'chrome-not-installed':
        return {'success':False,'status':'chrome-update-required','requestId':request_id,'notSent':True,
                'error':'Vælg Installer Chrome-udvidelse under Masterark. Indlæs den i den Chrome-profil, hvor du bruger Outlook, og vælg derefter Forbind Outlook igen.'}
    if kind in VERSIONED_ACTIONS and not extension_version_loaded(
        envelope['requiredExtensionVersion'], since=started_at if connecting_outlook else None
    ):
        if connecting_outlook:
            return {'success':False,'status':'chrome-update-required','requestId':request_id,'notSent':True,
                    'error':'Provi Tracker-udvidelsen svarer ikke. Åbn chrome://extensions i den Chrome-profil, hvor du bruger Outlook. Indlæs udvidelsen, hvis den mangler, eller genindlæs den, hvis den allerede er installeret.'}
        return {'success':False,'status':'chrome-update-required','requestId':request_id,**({'notSent':True} if kind=='outlook' else {}),'error':'Afventer den opdaterede Chrome-udvidelse. Åbn Chrome og klik på Provi Tracker-udvidelsen. Salget afventer, indtil den nye version er klar.'}
    request = folder / 'request.json'
    response = folder / 'response.json'
    with update_lock():
        existing = read_json(request, MAIL_LIMIT)
        if existing.get('expiresAt', 0) > time.time(): raise RuntimeError('En anden Chrome-kontrol er i gang. Prøv igen om lidt.')
        atomic_json(request, envelope)
    try:
        last_phase = None
        deadline = time.monotonic() + duration
        while time.monotonic() < deadline:
            if kind in VERSIONED_ACTIONS:
                progress = read_json(folder / 'progress.json')
                phase = progress.get('phase')
                phases = OUTLOOK_PHASES if kind == 'outlook' else SETUP_PHASES
                if progress.get('requestId')==request_id and phase in phases and phase!=last_phase:
                    last_phase=phase
                    print('PROVITRACKER_PROGRESS:'+json.dumps({'phase':phase}),file=sys.stderr,flush=True)
            result = read_json(response, MAIL_LIMIT)
            if result.get('requestId') == request_id:
                if kind=='probe' or result.get('success') is not True or (valid_outlook_result(result,envelope) if kind=='outlook' else valid_receipt(result, registration)): return result
                if kind=='outlook':
                    return {'success':False,'requestId':request_id,'error':'Outlook returnerede en ugyldig kvittering.'}
                return {'success':False,'error':'Excel returnerede en forkert kvittering. Kontrollér salget før genforsøg.'}
            time.sleep(.2)
        if kind == 'outlook':
            return {'success':False, 'requestId':request_id,
                    'error':'Chrome svarede ikke på Outlook-opgaven. Åbn Outlook og Provi Tracker-udvidelsen i Chrome.'}
        return {'success':False, 'error':'Chrome svarede ikke. Åbn Chrome og masterarket, og klik på Provi Tracker-udvidelsen. Prøv derefter igen.'}
    finally:
        if read_json(request, MAIL_LIMIT).get('requestId') == request_id: request.unlink(missing_ok=True)
        if read_json(response, MAIL_LIMIT).get('requestId') == request_id: response.unlink(missing_ok=True)

def prepare_native_stdio():
    if sys.platform == 'win32':
        import msvcrt
        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)

def native_main(origin):
    if origin != 'chrome-extension://' + extension_id() + '/': return 1
    prepare_native_stdio()
    last_id = None
    while True:
        message = read_frame(sys.stdin.buffer)
        if message is None: return 0
        request = read_json(root() / 'request.json', MAIL_LIMIT)
        live = request.get('type') in NATIVE_ACTIONS and request.get('expiresAt', 0) > time.time()
        if message.get('type') == 'poll':
            if not live:
                try:
                    sync_installed_extension()
                    with update_lock():
                        # A probe or another updater may have started since the initial read.
                        request = read_json(root() / 'request.json', MAIL_LIMIT)
                        live = request.get('type') in NATIVE_ACTIONS and request.get('expiresAt', 0) > time.time()
                        ready = ready_package()
                        loaded = message.get('extensionVersion')
                        if not live and ready and loaded:
                            if version_tuple(loaded) < version_tuple(ready['version']):
                                write_frame(sys.stdout.buffer, {'type': 'reload-extension', 'version': ready['version']})
                            elif loaded == ready['version']:
                                atomic_json(root() / 'loaded.json', {'version': loaded, 'checkedAt': time.time()})
                except (OSError, ValueError, RuntimeError) as exc:
                    write_frame(sys.stdout.buffer, {'type': 'extension-update-error', 'error': str(exc)[:500]})
            if live and request.get('requiredExtensionVersion'):
                try: current_version=version_tuple(message.get('extensionVersion','0'))
                except ValueError: current_version=(0,0,0,0)
                if current_version < version_tuple(request['requiredExtensionVersion']):
                    write_frame(sys.stdout.buffer,{'type':'reload-extension','version':request['requiredExtensionVersion']})
                    continue
            if live and request.get('requestId') != last_id and (valid_outlook_request(request) if request.get('type')=='outlook' else valid_workbook(request.get('workbookUrl', ''))):
                last_id = request['requestId']
                write_frame(sys.stdout.buffer, request)
        elif message.get('type') == 'progress' and live and request.get('type') in VERSIONED_ACTIONS and message.get('requestId')==last_id==request.get('requestId'):
            phases = OUTLOOK_PHASES if request.get('type') == 'outlook' else SETUP_PHASES
            if message.get('phase') in phases:
                atomic_json(root() / 'progress.json', {'requestId':last_id,'phase':message['phase']})
        elif message.get('type') == 'result' and live and message.get('requestId') == last_id == request.get('requestId'):
            if request.get('type')=='outlook':
                success=valid_outlook_result(message,request)
                result={key:message.get(key) for key in ['senderEmail','registrationId','recipient','contentHash','status']}
                result.update({'requestId':last_id,'success':success,'notSent':message.get('notSent') is True})
            elif request.get('type') == 'probe':
                success = message.get('success') is True and message.get('status') == 'chrome-connected'
                waiting_status = message.get('status') if message.get('status') in {'chrome-sleeping', 'chrome-login-required'} else 'error'
                result = {'requestId':last_id,'success':success,'status':'chrome-connected' if success else waiting_status}
            else:
                success = valid_receipt(message, request.get('registration', {}))
                result = {key:message.get(key) for key in ['requestId','scriptVersion','registrationId','orderNumber','row','status','worksheetName','worksheetId']}
                result['success'] = success
                if success and request.get('registration',{}).get('includeMail') is True:
                    if valid_mail_snapshot(message.get('mail'),message,request['registration']):result['mail']=message['mail']
                    elif message.get('mailError') in (
                        'Salget er registreret, men mailudsnittet kunne ikke hentes. Kontrollér masterarket og prøv mailen igen.',
                        'Excel bekræftede salget, men sendte ikke hele mailtabellen tilbage.'
                    ):result['mailError']=message['mailError']
                    else:result['mailError']='Salget er registreret, men mailudsnittet kunne ikke bekræftes. Prøv mailen igen.'
            if request.get('type') in {'install','register'} and isinstance(message.get('diagnostics'),dict): result['diagnostics']=safe_setup_report(message.get('diagnostics'))
            result['background'] = message.get('background') is True
            if not success: result['error'] = str(message.get('error', 'Excel bekræftede ikke salget. Kontrollér masterarket før genforsøg.'))[:500]
            atomic_json(root() / 'response.json', result)


SETUP_PHASES = {'login','probe','install-open','install-find','install-name','install-write','install-save','install-reopen','install-verify','open','run','parameter','submit','receipt'}
OUTLOOK_PHASES = {'outlook-permission','outlook-open','outlook-login','outlook-account','outlook-account-choice'}
def safe_setup_report(value):
    if not isinstance(value,dict): return {}
    report={'format':1,'kind':'install','extensionVersion':value.get('extensionVersion','') if isinstance(value.get('extensionVersion'),str) and value['extensionVersion'].replace('.','').isdigit() and len(value['extensionVersion'])<=24 else 'unknown'}
    if type(value.get('scriptUpdated')) is bool: report['scriptUpdated']=value['scriptUpdated']
    if value.get('scriptVersion')==4: report['scriptVersion']=4
    revision=value.get('scriptRevision')
    if isinstance(revision,str) and len(revision)==10 and all(c in '0123456789abcdef' for c in revision): report['scriptRevision']=revision
    if type(value.get('elapsedMs')) is int: report['elapsedMs']=max(0,min(value['elapsedMs'],3600000))
    report['phase']=value.get('phase') if isinstance(value.get('phase'),str) and value['phase'] in SETUP_PHASES else 'probe'
    report['stages']=[]
    for stage in value.get('stages',[])[:32] if isinstance(value.get('stages'),list) else []:
        if not isinstance(stage,dict) or not isinstance(stage.get('phase'),str) or stage['phase'] not in SETUP_PHASES: continue
        clean={'phase':stage['phase']}
        for key in ['firstMs','lastMs','visits']:
            if type(stage.get(key)) is int: clean[key]=max(0,min(stage[key],3600000))
        report['stages'].append(clean)
    report['events']=[]
    for item in value.get('events',[])[:120] if isinstance(value.get('events'),list) else []:
        if not isinstance(item,dict): continue
        event={}
        for key in ['event','phase','outcome','reason']:
            if isinstance(item.get(key),str) and item[key] in SETUP_REPORT_CODES: event[key]=item[key]
        for key in ['active','discarded','frozen','matched','codeMatched','saved','reopened','scriptMatched','defaultTest','attached','disabled','readOnly','runEnabled']:
            if type(item.get(key)) is bool: event[key]=item[key]
        for key in ['ms','lastMs','repeats','frames','office','dialogs','targets','fields','matches','frame','inflight']:
            if type(item.get(key)) is int: event[key]=max(0,min(item[key],3600000))
        report['events'].append(event)
    return report
SETUP_REPORT_CODES = SETUP_PHASES | {'office-dialog','script-updated','start','tab','navigation','injection','injected','rejected','finished','workbook-frames','office-frames','scan-error','result','error','none','other','permission','frame-gone','context-gone','waiting','parameter-script','parameter-field','parameter-run','parameters','ready','started','filled','refill','submitted','installed','next'}
