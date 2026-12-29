# Runs a command in a pseudo-terminal: run_in_pty.py COLS ROWS CMD...
import fcntl, os, pty, select, struct, sys, termios
cols, rows = int(sys.argv[1]), int(sys.argv[2])
pid, fd = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
    os.execvp(sys.argv[3], sys.argv[3:])
watch = [fd, 0]
while True:
    for r in select.select(watch, [], [])[0]:
        try: data = os.read(r, 65536)
        except OSError: data = b''
        if r == fd:
            if not data: sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
            os.write(1, data)
        elif data: os.write(fd, data)
        else: watch.remove(0)
