<?php

/**
 * Creates AzuraCast's first administrator, from AZURACAST_ADMIN_EMAIL and AZURACAST_ADMIN_PASSWORD.
 *
 * AzuraCast shows its setup page to anyone while it has no account. `app_startup` runs this before it
 * starts the web server, and stops when it fails, so that page is never open. It does what that page
 * does (`registerAction` in AzuraCast's SetupController). With an account it changes nothing: the
 * password in AzuraCast is then the owner's to change.
 */

declare(strict_types=1);

namespace Plugin\Opscrew;

use App\Console\Command\CommandAbstract;
use App\Container\EntityManagerAwareTrait;
use App\Entity\Repository\RolePermissionRepository;
use App\Entity\User;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Validator\Validator\ValidatorInterface;

#[AsCommand(
    name: 'opscrew:first-administrator',
    description: "Create AzuraCast's first administrator when it has no account.",
)]
final class FirstAdministrator extends CommandAbstract
{
    use EntityManagerAwareTrait;

    public function __construct(
        private readonly RolePermissionRepository $permissionRepo,
        private readonly ValidatorInterface $validator
    ) {
        parent::__construct();
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        if ($this->em->getRepository(User::class)->count([]) > 0) {
            return self::SUCCESS;
        }

        $email = trim((string)getenv('AZURACAST_ADMIN_EMAIL'));
        $password = trim((string)getenv('AZURACAST_ADMIN_PASSWORD'));
        if ($email === '' || $password === '') {
            $output->writeln(
                'OpsCrew: AzuraCast has no administrator yet, and its web address stays closed until it has. '
                . 'Set AZURACAST_ADMIN_EMAIL and AZURACAST_ADMIN_PASSWORD, then deploy again.'
            );
            return self::FAILURE;
        }

        $user = new User();
        $user->email = $email;
        $user->setNewPassword($password);
        $user->roles->add($this->permissionRepo->ensureSuperAdministratorRole());

        foreach ($this->validator->validate($user) as $error) {
            $output->writeln(
                'OpsCrew: AzuraCast refused the first administrator (' . $error->getPropertyPath() . '): '
                . $error->getMessage() . ' Correct AZURACAST_ADMIN_EMAIL, then deploy again.'
            );
            return self::FAILURE;
        }

        $this->em->persist($user);
        $this->em->flush();

        $output->writeln("OpsCrew: made AzuraCast's first administrator.");
        return self::SUCCESS;
    }
}
