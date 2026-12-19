"""Install the production Next.js host after local upstream readiness checks."""
import runpy,shlex,sys
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
HOST='www.365d4u.com'
CERT_NAME=HOST
REMOTE='/data/d4u_medusal'
deploy=runpy.run_path(str(ROOT/'scripts/deploy-production.py'))

def main():
    client,_=deploy['connect']();run=deploy['run'];s=client.open_sftp()
    try:
        target='/etc/nginx/sites-available/'+HOST+'.conf'
        try:
            original=s.open(target).read()
            (ROOT/'.private/medusa-nginx-before-domain.conf').write_bytes(original)
        except FileNotFoundError:pass
        run(client,'mkdir -p '+REMOTE+'/shared/acme/.well-known/acme-challenge')
        if '--http-only' in sys.argv and 'original' in locals() and b'd365-order-paid-relay' in original:
            raise RuntimeError('Active payment relay requires the HTTPS configuration')
        if '--http-only' in sys.argv:
            conf='server { listen 80; server_name '+HOST+'; location ^~ /.well-known/acme-challenge/ { root '+REMOTE+'/shared/acme; } location / { return 503; } }\n'
        else:
            run(client,'test -f /etc/letsencrypt/live/'+CERT_NAME+'/fullchain.pem')
            run(client,'curl -fsS --max-time 3 http://127.0.0.1:9055/ready >/dev/null && curl -fsS --max-time 5 http://127.0.0.1:3001/ >/dev/null')
            conf=runpy.run_path(str(ROOT/'scripts/configure-nginx.py'))['render_production_config'](HOST)
            conf=conf.replace('/live/'+HOST+'/', '/live/'+CERT_NAME+'/')
            from paid_queue_config import add_relay_locations
            conf=add_relay_locations(conf)
        with s.open(target,'w') as f:f.write(conf)
        run(client,'ln -sfn '+shlex.quote(target)+' /etc/nginx/sites-enabled/'+HOST+'.conf && nginx -t && systemctl reload nginx')
        if '--http-only' not in sys.argv:
            hook='/etc/letsencrypt/renewal-hooks/deploy/d4u-medusa-nginx.sh'
            with s.open(hook,'w') as f:f.write('#!/bin/sh\nset -eu\n/usr/sbin/nginx -t\n/bin/systemctl reload nginx\n')
            s.chmod(hook,0o755)
        print('Configured '+HOST+(' HTTP certificate challenge' if '--http-only' in sys.argv else ' HTTPS'))
    finally:s.close();client.close()

if __name__=='__main__':main()
