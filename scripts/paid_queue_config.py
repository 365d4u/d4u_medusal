from pathlib import Path
import shlex

ROOT = Path(__file__).resolve().parents[1]
SNIPPET = 'include /etc/nginx/snippets/d365-order-paid-relay.conf;'
TEST_SNIPPET = 'include /etc/nginx/snippets/d365-order-paid-relay-test.conf;'

def add_relay_locations(config):
    if SNIPPET in config and TEST_SNIPPET in config:
        return config
    lines = config.splitlines(True)
    tls = [index for index, line in enumerate(lines) if 'listen 443 ssl' in line]
    if len(tls) != 1:
        raise ValueError('Expected one HTTPS storefront server')
    lines[tls[0]+1:tls[0]+1] = ['    '+item+'\n' for item in (SNIPPET,TEST_SNIPPET) if item not in config]
    return ''.join(lines)

def install_client(sftp, run, environment):
    if environment not in ('production','test'):
        raise ValueError('Unknown storefront environment')
    template = ROOT/'deploy'/'paid-queue'/environment/'65-order-paid-relay.conf'
    target = '/etc/systemd/system/d4u-medusa-backend.service.d'
    identity = '/etc/order-paid-relay/medusa'+('-test' if environment == 'test' else '')+'-client.env'
    expected = ('https://medusa.365d4u.com/v1/order-paid-test' if environment == 'test'
                else 'https://www.365d4u.com/v1/order-paid')
    # Validate the protected host file without returning any of its contents to the deploy client.
    validate = ("import sys,shlex; from pathlib import Path; "
                "fields=dict(word.split('=',1) for word in shlex.split(Path(sys.argv[1]).read_text(),comments=True)); "
                "sys.exit(0 if fields.get('PAID_RABBIT_PUBLISH_URL')==sys.argv[2] and "
                "fields.get('PAID_RABBIT_USER') and fields.get('PAID_RABBIT_PASSWORD') else 1)")
    run('test -s '+identity+' && test "$(stat -c %a '+identity+')" = 600 && python3 -c '
        +shlex.quote(validate)+' '+identity+' '+shlex.quote(expected)+' && mkdir -p '+target)
    with sftp.open(target+'/65-order-paid-relay.conf.tmp', 'wb') as file:
        file.write(template.read_bytes().replace(b'\r\n', b'\n'))
    sftp.posix_rename(target+'/65-order-paid-relay.conf.tmp',target+'/65-order-paid-relay.conf')
