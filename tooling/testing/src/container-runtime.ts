/** Testcontainers ignores Docker contexts, which is how Colima and OrbStack publish their socket. */
export const useDockerContext = () => {
	if (process.env["DOCKER_HOST"] || Bun.which("docker") === null) {
		return;
	}
	const { stdout, success } = Bun.spawnSync(
		["docker", "context", "inspect", "--format", "{{.Endpoints.docker.Host}}"],
		{ stderr: "ignore" },
	);
	if (!success) {
		return;
	}
	process.env["DOCKER_HOST"] = stdout.toString().trim();
	if (process.platform === "darwin") {
		// Containers mount the socket from the virtual machine, where it has the standard path.
		process.env["TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE"] ??= "/var/run/docker.sock";
	}
};
