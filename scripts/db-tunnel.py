"""Forward a local loopback port to PostgreSQL on the Medusa SSH host."""
import argparse
import errno
import os
import select
import socketserver
import sys
from pathlib import Path


LOOPBACK = '127.0.0.1'


def port(value):
    number = int(value)
    if not 1 <= number <= 65535:
        raise argparse.ArgumentTypeError('expected a port between 1 and 65535')
    return number


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ssh-host', default=os.getenv('DEPLOY_SSH_HOST', '177.3.43.115'))
    parser.add_argument('--ssh-port', type=port, default=os.getenv('DEPLOY_SSH_PORT', '32783'))
    parser.add_argument('--ssh-user', default=os.getenv('DEPLOY_SSH_USER', 'root'))
    parser.add_argument('--ssh-key', default=os.getenv('DEPLOY_SSH_KEY'))
    parser.add_argument('--pg-port', type=port, default=os.getenv('DEPLOY_PG_PORT', '8432'))
    parser.add_argument('--local-pg-port', type=port, default=os.getenv('LOCAL_PG_PORT', '8432'))
    return parser.parse_args(argv)


class Handler(socketserver.BaseRequestHandler):
    def handle(self):
        with self.server.transport.open_channel('direct-tcpip', self.server.destination,
                                                self.request.getpeername(), timeout=20) as channel:
            while True:
                ready, _, _ = select.select([self.request, channel], [], [])
                for source in ready:
                    data = source.recv(65536)
                    if not data:
                        return
                    (channel if source is self.request else self.request).sendall(data)


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def handle_error(self, request, client_address):
        print('PostgreSQL forwarding connection closed with an error.', file=sys.stderr)

    def service_actions(self):
        if not self.transport.is_active():
            raise ConnectionError('SSH connection closed')


def main():
    args = parse_args()
    import paramiko

    try:
        with Server((LOOPBACK, args.local_pg_port), Handler) as server, paramiko.SSHClient() as client:
            client.load_system_host_keys()
            # Explicit identity first, otherwise Paramiko searches the agent and ~/.ssh.
            client.connect(args.ssh_host, port=args.ssh_port, username=args.ssh_user,
                           key_filename=str(Path(args.ssh_key).expanduser()) if args.ssh_key else None,
                           password=os.getenv('DEPLOY_SSH_PASSWORD') or None,
                           look_for_keys=True, allow_agent=True, timeout=20)
            server.transport = client.get_transport()
            server.transport.set_keepalive(30)
            server.destination = (LOOPBACK, args.pg_port)
            with server.transport.open_channel('direct-tcpip', server.destination,
                                               server.server_address, timeout=20):
                pass
            print(f'PostgreSQL tunnel ready on {LOOPBACK}:{args.local_pg_port} '
                  f'via {args.ssh_host}:{args.ssh_port} to {LOOPBACK}:{args.pg_port}. '
                  'Press Ctrl+C to stop.', flush=True)
            server.serve_forever()
    except KeyboardInterrupt:
        print('PostgreSQL tunnel stopped.', flush=True)
    except (OSError, paramiko.SSHException) as exc:
        if isinstance(exc, OSError) and exc.errno == errno.EADDRINUSE:
            print(f'Local port {LOOPBACK}:{args.local_pg_port} is already in use.', file=sys.stderr)
        else:
            print(f'Tunnel failed ({type(exc).__name__}). Check the SSH host key, '
                  'authentication and PostgreSQL listener.', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
