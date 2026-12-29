use std::io;
use std::os::fd::RawFd;

/// Closes every open descriptor from `first` to `last`. Linux before 5.9 has no `close_range`, so
/// there the open descriptors are listed and closed one by one, which needs a single thread.
pub fn close_range(first: RawFd, last: RawFd) -> io::Result<()> {
    // SAFETY: callers name only descriptors that nothing in the process uses afterwards.
    if unsafe { libc::syscall(libc::SYS_close_range, first, last, 0) } == 0 {
        return Ok(());
    }
    let error = io::Error::last_os_error();
    if error.raw_os_error() != Some(libc::ENOSYS) {
        return Err(error);
    }
    let open = std::fs::read_dir("/proc/self/fd")?
        .map(|entry| {
            entry?
                .file_name()
                .to_str()
                .and_then(|name| name.parse::<RawFd>().ok())
                .ok_or_else(|| io::Error::other("invalid descriptor name"))
        })
        .collect::<io::Result<Vec<_>>>()?;
    for fd in open.into_iter().filter(|fd| (first..=last).contains(fd)) {
        // SAFETY: as above. The listing's own descriptor is already closed, which close reports as EBADF.
        unsafe { libc::close(fd) };
    }
    Ok(())
}
